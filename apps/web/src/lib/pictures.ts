/**
 * apps/web/src/lib/pictures.ts — a picture on its way from the owner's device to the library.
 *
 * It is made small HERE, on the device: a phone photo of 6 MB never travels. Drawing it on a canvas and saving it again
 * also leaves behind where and when it was taken; the server removes that once more (`domain/pictures/inspect.ts`).
 */
import { ApiError, pageHeaders, refusal, type EmailDesign, type DesignBlock, type PictureFacts, type PictureView } from './api.ts';

/** The widest a message is drawn is 600; twice that stays sharp on a good screen. */
export const MAX_WIDTH = 1200, MAX_HEIGHT = 1600;
/** A little below the server's limit, so what is sent is always accepted. */
export const TARGET_BYTES = 230_000;

export const imageUrl = (id: string): string => `/api/pictures/${id}/image`;
export const toFacts = (p: PictureView): PictureFacts =>
  ({ pictureId: p.id, sha256: p.sha256, width: p.width, height: p.height, bytes: p.sizeBytes, kind: p.contentType === 'image/png' ? 'png' : 'jpeg' });

export function fit(width: number, height: number, scale = 1): { width: number; height: number } {
  const k = Math.min(1, MAX_WIDTH / width, MAX_HEIGHT / height) * scale;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** What to try, best first: a picture with see-through parts stays a PNG while it can, then sharpness goes before size. */
export function attempts(transparent: boolean): { type: 'image/png' | 'image/jpeg'; quality: number; scale: number }[] {
  const jpeg = [0.86, 0.76, 0.66].map((quality) => ({ type: 'image/jpeg' as const, quality, scale: 1 }));
  const smaller = [0.8, 0.62, 0.48].map((scale) => ({ type: 'image/jpeg' as const, quality: 0.7, scale }));
  const png = [1, 0.7, 0.45, 0.3].map((scale) => ({ type: 'image/png' as const, quality: 1, scale }));
  return [...(transparent ? png : []), ...jpeg, ...smaller];
}

export class PictureProblem extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

async function open(file: Blob): Promise<ImageBitmap> {
  // `from-image`: a photo taken with the phone on its side stands up straight before that note is thrown away.
  try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new PictureProblem('unreadable'); }
}

function draw(source: ImageBitmap, size: { width: number; height: number }, ground: string | null): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size.width; canvas.height = size.height;
  const g = canvas.getContext('2d');
  if (!g) throw new PictureProblem('unreadable');
  if (ground) { g.fillStyle = ground; g.fillRect(0, 0, size.width, size.height); }
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, 0, 0, size.width, size.height);
  return canvas;
}

const seeThrough = (canvas: HTMLCanvasElement): boolean => {
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 250) return true;
  return false;
};

export async function shrink(file: Blob): Promise<Blob> {
  const source = await open(file);
  try {
    if (source.width < 16 || source.height < 16) throw new PictureProblem('picture_dimensions');
    const transparent = file.type !== 'image/jpeg' && seeThrough(draw(source, fit(source.width, source.height, 0.25), null));
    for (const a of attempts(transparent)) {
      const canvas = draw(source, fit(source.width, source.height, a.scale), a.type === 'image/jpeg' ? '#ffffff' : null);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, a.type, a.quality));
      if (blob && blob.size <= TARGET_BYTES) return blob;
    }
  } finally { source.close(); }
  throw new PictureProblem('picture_too_large');
}

/** Shrink and send one picture. Throws a `PictureProblem` whose code the screens have words for. */
export async function addPicture(file: File): Promise<PictureView> {
  const blob = await shrink(file);
  const body = new FormData();
  body.append('name', file.name || 'image');
  body.append('file', blob, blob.type === 'image/png' ? 'picture.png' : 'picture.jpg');
  let response: Response;
  try {
    response = await fetch('/api/pictures', { method: 'POST', headers: pageHeaders(true), credentials: 'same-origin', body });
  } catch { throw new PictureProblem('offline'); }
  const payload = await response.json().catch(() => null) as { picture?: PictureView; error?: string } | null;
  if (!response.ok) refusal(response.status, payload ?? {}, '');   // a page whose business changed learns it here too
  if (!response.ok || !payload?.picture) throw new PictureProblem(payload?.error ?? 'other');
  return payload.picture;
}
export const problemCode = (err: unknown): string =>
  (err instanceof PictureProblem || err instanceof ApiError ? err.code : 'other');

/** Pictures in a drop or a paste; everything else in it is left alone. */
export const picturesIn = (data: DataTransfer | null): File[] => [...(data?.files ?? [])].filter((f) => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));

export const pictureOf = (b: DesignBlock) => ('picture' in b ? b.picture ?? null : null);
/** Each picture once, as it travels: the logo counts while the top line is shown. */
export function designPictures(d: EmailDesign | null): PictureFacts[] {
  if (!d) return [];
  const all: PictureFacts[] = [...(d.logo && d.masthead ? [d.logo] : []), ...d.blocks.flatMap((b) => pictureOf(b) ?? [])];
  return [...new Map(all.map((p) => [p.pictureId, p])).values()];
}
export const MESSAGE_BYTES = 600_000;
