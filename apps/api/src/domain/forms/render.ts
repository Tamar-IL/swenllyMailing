/**
 * apps/api/src/domain/forms/render.ts: a form as a web page. One plain HTML document: no script, no font, no address of anybody
 * else's, about 6 KB. It is what `/f/<token>` answers and what the editor's preview shows, so the owner sees the real thing.
 *
 * NOTHING A READER TYPED IS EVER WRITTEN HERE. A form with a mistake says which field was wrong and comes back empty (the
 * browser's own "back" still has the values); the "one more press" page carries the values sealed (`stamp.ts`), unreadable.
 */
import { createHash } from 'node:crypto';
import type { FormPageWords } from '../../i18n/forms.he.ts';
import { themeFor, type PaletteId } from '../design/theme.ts';
import type { FieldKind } from '../people/values.ts';
import type { FormContent } from './model.ts';
import { CORNERS, FONTS, skinOf } from './skin.ts';

export type PageLook = { palette: PaletteId; accent: string | null; font: 'modern' | 'classic'; logoSrc: string | null; pictureSrc: string | null };
export type FormProblem = { kind: 'email' } | { kind: 'consent' } | { kind: 'missing' | 'too_long' | 'not_a_number' | 'not_a_date'; label: string };
export type FormPageInput = {
  words: FormPageWords;
  business: string;
  /** Where to mail instead. On every page, whatever happened. */
  mailAddress: string;
  look: PageLook;
  content: FormContent;
  fieldKinds: ReadonlyMap<string, FieldKind>;
} & (
  | { view: 'form'; action: string; stamp: string; problems?: readonly FormProblem[] }
  | { view: 'one_more'; action: string; sealed: string }
  | { view: 'thanks' }
);
export type NoticePageInput = { words: FormPageWords; notice: { title: string; text: string }; mailAddress: string | null; business: string | null; look: PageLook };

/** Named by what they are, not by their place: a form pasted into somebody's site months ago still means the same thing. */
export const fieldInput = (fieldId: string): string => `f_${fieldId}`;
export const choiceInput = (groupId: string): string => `g_${groupId}`;

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const br = (s: string): string => esc(s).replace(/\n/g, '<br>');
/** Written only in English, on a Hebrew page: its full stop would jump to the other side. One Hebrew letter, and the line is Hebrew. */
export const isLatin = (s: string): boolean => /[a-z]/i.test(s) && !/[\u0590-\u08ff]/.test(s);
/** What the owner wrote, on one line or more. */
const lines = (s: string): string => (isLatin(s) ? `<bdi dir="ltr">${br(s)}</bdi>` : br(s));

type Shape = Pick<FormContent['look'], 'layout' | 'big' | 'corners' | 'align'>;
const PLAIN_SHAPE: Shape = { layout: 'card', big: false, corners: 'soft', align: 'start' };
/** The picture stands beside the form, and only where the layout has a place for it. */
const pictureOf = (look: PageLook, layout: Shape['layout']): string | null => (layout === 'split' ? look.pictureSrc : null);

function css(look: PageLook, shape: Shape): string {
  const { layout, big } = shape;
  const t = themeFor(look.palette, look.accent), k = skinOf(layout, look.palette, look.accent), c = CORNERS[shape.corners];
  const s = big ? 20 : 17, beside = pictureOf(look, layout) !== null;
  const page = layout === 'plain' || layout === 'minimal' ? '#ffffff' : layout === 'soft' ? '#ffffff' : t.page;
  const box = `border-radius:${c.box}px`;
  const layouts: Record<Shape['layout'], string> = {
    card: `.main{background:#fff;border:1px solid ${k.line};border-top:6px solid ${k.title};${box};padding:28px 24px}`,
    band: `.main{background:#fff;border:1px solid ${k.line};${box};overflow:hidden}
.head{background:${t.accent};color:${t.onAccent};padding:28px 24px}
.head h1,.head .from{color:${t.onAccent}}
.logo{background:#fff;padding:8px 12px;border-radius:${c.field}px}
.body{padding:2px 24px 26px}`,
    plain: `.head{padding:0 0 18px;border-bottom:3px solid ${k.title}}`,
    split: `.main{background:#fff;border:1px solid ${k.line};${box};overflow:hidden}
.head{background:${t.accent};color:${t.onAccent};padding:32px 26px}
.head h1,.head .from{color:${t.onAccent}}
.logo{background:#fff;padding:8px 12px;border-radius:${c.field}px}
.body{padding:4px 26px 28px}
.pic{display:block;width:100%;height:240px;object-fit:cover}
@media (min-width:700px){.wrap{max-width:${big ? 980 : 880}px}.main{display:grid;grid-template-columns:2fr 3fr}${beside
    ? '.main{grid-template-rows:auto 1fr}.pic{grid-row:1/3;height:0;min-height:100%}'
    : '.head{display:flex;flex-direction:column;justify-content:center}.body{padding-top:12px}'}}`,
    bold: `.main{background:${k.ground};color:${k.ink};${box};padding:34px 28px}
.logo{background:#fff;padding:8px 12px;border-radius:${c.field}px}`,
    dark: `.main{background:${k.ground};color:${k.ink};${box};padding:34px 28px;border-bottom:6px solid ${k.line}}
.logo{background:#fff;padding:8px 12px;border-radius:${c.field}px}`,
    framed: `.main{background:#fff;border:2px solid ${k.title};outline:1px solid ${k.title};outline-offset:5px;${box};padding:32px 26px}
.head{padding:0 0 18px;border-bottom:1px solid ${k.title}}`,
    minimal: `.main{padding:12px 0}
.main input[type=text],.main input[type=email],.main input[type=date]{border-width:0 0 2px;border-radius:0;padding:0 2px}
.consent{padding:0}`,
    soft: `.main{background:${k.ground};border:1px solid ${k.line};${box};padding:32px 26px}`,
  };
  const narrow: Record<Shape['layout'], string> = {
    card: '.main{padding-inline:18px}', band: '.head,.body{padding-inline:18px}', plain: '.main{padding-inline:6px}', split: '.head,.body{padding-inline:18px}',
    bold: '.main{padding-inline:20px}', dark: '.main{padding-inline:20px}', framed: '.main{padding-inline:16px}', minimal: '.main{padding-inline:6px}', soft: '.main{padding-inline:18px}',
  };
  return `*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:${page};color:${t.ink};font:${s}px/1.6 ${FONTS[look.font]}}
.wrap{max-width:${big ? 620 : 520}px;margin:0 auto;padding:28px 16px 36px}
.logo{display:block;max-width:220px;max-height:84px;height:auto;margin:0 0 18px}
h1{font-size:${big ? 38 : 29}px;line-height:1.25;margin:0;font-weight:700;color:${k.title}}
.intro{margin:10px 0 0}
.from{margin:0 0 6px;font-size:${s - 2}px;color:${k.muted}}
form,.box{margin:22px 0 0}
label,legend{display:block;font-weight:600;padding:0}
.f{margin:0 0 18px}
.opt{font-weight:400;color:${k.muted};font-size:${s - 2}px}
input[type=text],input[type=email],input[type=date]{display:block;width:100%;height:${big ? 60 : 50}px;margin:6px 0 0;padding:0 14px;border:1px solid ${k.field};border-radius:${c.field}px;background:#fff;color:${t.ink};font:inherit}
input[type=email]{direction:ltr;text-align:end}
input:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid ${k.focus};outline-offset:2px}
fieldset{border:0;margin:0 0 18px;padding:0;min-width:0}
.c{display:flex;align-items:flex-start;padding:8px 0;font-weight:400;cursor:pointer}
.c input{flex:none;width:22px;height:22px;margin:3px 0 0;margin-inline-end:10px;accent-color:${t.accent}}
.consent{background:${k.note};border-radius:${Math.min(c.field, 16)}px;padding:12px 14px;margin:0 0 16px;font-size:${s - 1}px}
.consent .c{padding:0}
button{display:block;width:100%;min-height:${big ? 64 : 54}px;padding:10px 18px;border:0;border-radius:${c.field}px;background:${k.button};color:${k.buttonInk};font:inherit;font-weight:700;font-size:${big ? 23 : 19}px;cursor:pointer}
button:hover{background:${k.hover}}
.note{margin:12px 0 0;font-size:${s - 2}px;color:${k.muted}}
.mail{margin:22px 0 0;padding:16px 0 0;border-top:1px solid ${k.line};font-size:${s - 1}px}
.mail a{display:inline-block;padding:6px 0;direction:ltr;text-align:end;unicode-bidi:isolate;font-weight:600;color:${k.link};overflow-wrap:anywhere}
.bad{margin:0 0 18px;padding:12px 14px;border:1px solid #a4262c;border-radius:10px;background:#fdf3f3;color:#7d1a1f}
.bad ul{margin:4px 0 0;padding:0;padding-inline-start:20px}
.hp{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
${layout === 'card' ? layouts.card : ''}
${layout === 'band' ? layouts.band : ''}
${layout === 'card' || layout === 'band' ? '' : layouts[layout]}${shape.align === 'center' ? '\n.head{text-align:center}.logo{margin-inline:auto}.note,.mail{text-align:center}' : ''}
@media (max-width:420px){.wrap{padding:14px 10px 24px}${narrow[layout]}h1{font-size:${big ? 32 : 26}px}}
`;
}

/** The page and the only style its policy allows. */
export type RenderedPage = { html: string; styleHash: string };

function document(words: FormPageWords, title: string, style: string, body: string): RenderedPage {
  return {
    styleHash: `sha256-${createHash('sha256').update(style, 'utf8').digest('base64')}`,
    html: `<!doctype html>
<html lang="${words.lang}" dir="${words.dir}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${style}</style></head>
<body><div class="wrap"><main class="main">${body}</main></div></body>
</html>`,
  };
}

const head = (words: FormPageWords, look: PageLook, business: string | null, title: string, intro: string): string =>
  `<div class="head">${look.logoSrc ? `<img class="logo" src="${esc(look.logoSrc)}" alt="${esc(business ?? '')}">` : ''}`
  + `${business ? `<p class="from">${esc(words.from(business))}</p>` : ''}<h1>${lines(title)}</h1>${intro ? `<p class="intro">${lines(intro)}</p>` : ''}</div>`;

/** A long address on a narrow phone breaks before its "@", not in the middle of a word. */
const mailLink = (address: string): string => `<a href="mailto:${esc(address)}">${esc(address).replace('@', '<wbr>@')}</a>`;
const mailRoute = (words: FormPageWords, address: string): string =>
  `<p class="mail">${esc(words.mailRoute)}<br>${mailLink(address)}</p>`;

export const problemText = (w: FormPageWords, p: FormProblem): string =>
  ('label' in p ? w.problem[p.kind](p.label) : w.problem[p.kind]);

function formBody(i: FormPageInput & { view: 'form' }): string {
  const { content: c, words: w } = i;
  const mark = (required: boolean): string => (required ? '' : ` <span class="opt">${esc(w.optional)}</span>`);
  const input = (id: string, label: string, required: boolean, attrs: string): string =>
    `<div class="f"><label for="${id}">${lines(label)}${mark(required)}</label><input id="${id}" name="${id}" ${attrs}${required ? ' required' : ''}></div>`;
  const fields = c.fields.map((f) => {
    if (f.kind === 'name') return input('name', f.label || w.name, f.required, 'type="text" autocomplete="name" maxlength="100"');
    const kind = i.fieldKinds.get(f.fieldId);
    // A field deleted since: nothing to ask for.
    if (!kind) return '';
    return input(fieldInput(f.fieldId), f.label, f.required, kind === 'date' ? 'type="date"' : kind === 'number' ? 'type="text" inputmode="decimal" maxlength="30"' : 'type="text" maxlength="200"');
  }).join('');
  const choice = c.choice && c.choice.options.length > 0
    ? `<fieldset><legend>${lines(c.choice.label)}</legend>${c.choice.options.map((o) => `<label class="c"><input type="checkbox" name="${choiceInput(o.groupId)}" value="1"><span>${lines(o.label)}</span></label>`).join('')}</fieldset>` : '';
  const problems = i.problems && i.problems.length > 0
    ? `<div class="bad" role="alert">${esc(w.problems)}<ul>${i.problems.map((p) => `<li>${esc(problemText(w, p))}</li>`).join('')}</ul></div>` : '';
  const consent = c.consentTick
    ? `<div class="consent"><label class="c"><input type="checkbox" name="consent" value="1" required><span>${lines(c.consent)}</span></label></div>`
    : `<p class="consent">${lines(c.consent)}</p>`;
  return `${problems}<form method="post" action="${esc(i.action)}" accept-charset="utf-8">
<div class="f"><label for="email">${esc(w.email)}</label><input id="email" name="email" type="email" autocomplete="email" maxlength="254" required></div>
${fields}${choice}
<div class="hp" aria-hidden="true"><label for="website">${esc(w.honeypot)}</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<input type="hidden" name="s" value="${esc(i.stamp)}">
${consent}<button type="submit">${lines(c.button || c.title)}</button><p class="note">${esc(w.confirmNotice)}</p></form>`;
}

export function renderFormPage(i: FormPageInput): RenderedPage {
  const { content: c, words: w } = i;
  const [title, intro, body] = i.view === 'form' ? [c.title, c.intro, formBody(i)]
    : i.view === 'thanks' ? [c.thanksTitle, c.thanksText, '']
    : [w.oneMore.title, w.oneMore.text, `<form method="post" action="${esc(i.action)}"><p class="consent">${lines(c.consent)}</p><input type="hidden" name="s" value="${esc(i.sealed)}"><button type="submit">${esc(w.oneMore.button)}</button><p class="note">${esc(w.confirmNotice)}</p></form>`];
  const picture = pictureOf(i.look, c.look.layout);
  return document(w, `${title} | ${i.business}`, css(i.look, c.look),
    `${picture ? `<img class="pic" src="${esc(picture)}" alt="">` : ''}${head(w, i.look, i.business, title, intro)}<div class="body">${body}${mailRoute(w, i.mailAddress)}</div>`);
}

/** Paused, busy, not found: a sentence, and where to mail when there is a place. */
export function renderNotice(i: NoticePageInput): RenderedPage {
  return document(i.words, i.notice.title, css(i.look, PLAIN_SHAPE),
    `${head(i.words, i.look, i.business, i.notice.title, i.notice.text)}${i.mailAddress ? `<p class="mail">${mailLink(i.mailAddress)}</p>` : ''}`);
}

/** The policy of the public page: its own style, its own logo and picture, its own form, and nothing else in the world. */
export const publicCsp = (styleHash: string): string =>
  `default-src 'none'; style-src '${styleHash}'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
