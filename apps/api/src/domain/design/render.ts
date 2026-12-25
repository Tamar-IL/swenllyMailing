/**
 * apps/api/src/domain/design/render.ts — the ONE place a design becomes a message: a text part and an HTML
 * part, from the same blocks, for one recipient. Pure: no database, no clock, no network.
 *
 * HOW THE HTML IS BUILT, and why. Table layout, inline styles, `bgcolor` beside every CSS background, no
 * `<style>`, no class, no remote reference of any kind. A picture is a part of the message itself (`cid:`), its words
 * sit beside it in `alt`, and a title "over" one is live text on a solid colour under it: what a filter strips out
 * leaves a message that still reads. Buttons are padded table cells, and under
 * each one the full address is printed: a link the reader's filter will not open can still be read (L-04).
 *
 * The unsubscribe footer is appended HERE, from the very same `renderFooter` text the plain part carries,
 * so no block and no design can replace, restyle away or precede it.
 */
import { AUDIENCE_LABEL } from '../delivery/lanes.ts';
import { lanePlaceholder } from '../delivery/placeholder.ts';
import { escapeHtml, inlineHtml, inlineText, linkHtml } from './markup.ts';
import type { Block, EmailDesign, PictureFacts, PictureRef } from './model.ts';
import { personalise, type Person } from './personalize.ts';
import { darkOf, mix, onTint, themeFor, type Theme } from './theme.ts';
import { HEBREW, WORDS, type Direction } from './words.ts';

export type RenderContext = {
  /** `null` keeps the merge fields as typed: the form stored in `body_text` and read by the lint. */
  person: Person | null;
  /** The groups this recipient is in; `null` = show every conditional block (the lint and the owner's full view). */
  groupIds: ReadonlySet<string> | null;
  /** The owner's own mailbox: where a `reply` button writes to. */
  replyAddress: string;
  brandName: string;
  /** fileId → what the lane says right now (a URL, or an honest sentence). Absent = keep the placeholder. */
  files?: ReadonlyMap<string, string>;
  /**
   * Where a picture's bytes are. Absent = inside this message (`cidOf`). A preview passes the bytes as data; `null` for
   * a picture draws what a reader gets when it was removed: its words.
   */
  pictureSrc?: (p: PictureFacts) => string | null;
  /** Block ids of a ready design that are meant to get a picture: drawn as an empty frame, in the gallery only. */
  spots?: ReadonlySet<string>;
};

/** The name a picture has inside the message. Ours alone: the lint tells our pictures from anything else by it. */
export const cidOf = (pictureId: string): string => `p${pictureId.replaceAll('-', '')}@pictures`;

const RULE = '─'.repeat(30);
const FONTS = {
  modern: "'Assistant','Heebo',Arial,'Helvetica Neue',Helvetica,sans-serif",
  classic: "'Frank Ruhl Libre','David Libre',David,'Times New Roman',Georgia,serif",
};
const TONES = {
  success: { bg: '#edf7f0', bar: '#1f6b3f' },
  warning: { bg: '#fdf5e4', bar: '#8a5a00' },
  neutral: { bg: '#f4f5f7', bar: '#59606e' },
};
const SPACE = { small: 8, medium: 20, large: 40 };
const REPLY_HINT = 'או פשוט השיבו להודעה הזו';

export const visibleBlocks = (d: EmailDesign, groupIds: ReadonlySet<string> | null): Block[] =>
  groupIds === null ? d.blocks
    : d.blocks.filter((b) => b.showTo === null || groupIds.has(b.showTo.groupId) === (b.showTo.mode === 'in'));

// ---- the text part -----------------------------------------------------------------------------

function blockText(b: Block, ctx: RenderContext): string {
  const p = (s: string): string => inlineText(personalise(s, ctx.person));
  const lines = (...xs: (string | false)[]): string => xs.filter((x): x is string => x !== false && x !== '').join('\n');
  const pic = (ref: PictureRef | undefined): string => (ref ? WORDS.picture(p(ref.alt)) : '');
  switch (b.type) {
    case 'picture': return lines(pic(b.picture), p(b.caption), b.url);
    case 'pictureText': return lines(pic(b.picture), b.title !== '' && `▪ ${p(b.title)}`, p(b.text), b.url);
    case 'hero': return lines(pic(b.picture), p(b.kicker), `*** ${p(b.title)} ***`, p(b.subtitle));
    case 'heading': return b.level === 1 ? `=== ${p(b.text)} ===` : `▪ ${p(b.text)}`;
    case 'text': return p(b.text);
    case 'list': return b.items.map((item, i) => `${b.style === 'number' ? `${i + 1}.` : b.style === 'check' ? '✓' : '•'} ${p(item)}`).join('\n');
    case 'button': return b.action === 'link' ? `${p(b.label)}:\n${b.url}` : ctx.replyAddress === '' ? `${p(b.label)}:\nהשיבו להודעה הזו.` : `${p(b.label)}:\nשלחו מייל לכתובת ${ctx.replyAddress}, ${REPLY_HINT}.`;
    case 'callout': return lines(b.title !== '' && `▪ ${p(b.title)}`, p(b.text));
    case 'product': return lines(pic(b.picture), `▪ ${p(b.title)}`, p(b.description),
      b.price !== '' && `מחיר: ${p(b.price)}${b.oldPrice === '' ? '' : ` (במקום ${p(b.oldPrice)})`}`, p(b.note));
    case 'coupon': return lines(p(b.title), `קוד הטבה: ${p(b.code)}`, p(b.note));
    case 'event': return lines(`▪ ${p(b.title)}`, `תאריך: ${p(b.date)}`, b.time !== '' && `שעה: ${p(b.time)}`, b.place !== '' && `מקום: ${p(b.place)}`, p(b.note));
    case 'columns': return b.columns.map((c) => lines(c.title !== '' && `▪ ${p(c.title)}`, p(c.text))).join('\n\n');
    case 'quote': return lines(`"${p(b.text)}"`, b.author !== '' && `— ${p(b.author)}`);
    case 'prices': return lines(b.title !== '' && `▪ ${p(b.title)}`, ...b.rows.map((r) => `• ${p(r.name)}${r.price === '' ? '' : `: ${p(r.price)}`}${r.note === '' ? '' : ` (${p(r.note)})`}`));
    case 'details': return lines(b.title !== '' && `▪ ${p(b.title)}`, ...b.rows.map((r) => `${r.label === '' ? '' : `${p(r.label).replace(/:$/, '')}: `}${p(r.value)}`));
    case 'steps': return lines(b.title !== '' && `▪ ${p(b.title)}`, ...b.rows.map((r, i) => lines(`${i + 1}. ${p(r.title)}`, p(r.text))));
    case 'stats': return lines(...b.rows.map((r) => `${p(r.value)} ${p(r.label)}`));
    case 'divider': return RULE;
    case 'spacer': return '';
    case 'file': return [
      RULE, `הקובץ: ${b.name} (${b.sizeText})`, '',
      `▪ ${AUDIENCE_LABEL['filtered-internet']}:`, `  ${ctx.files?.get(b.fileId) ?? lanePlaceholder(b.fileId, 'public-link')}`, '',
      `▪ ${AUDIENCE_LABEL['email-only']}:`, '  שלחו מייל ריק לכתובת הזו, והקובץ יישלח אליכם:', `  ${b.requestAddress}`, RULE,
    ].join('\n');
  }
}

export const renderDesignText = (d: EmailDesign, ctx: RenderContext): string =>
  visibleBlocks(d, ctx.groupIds).map((b) => blockText(b, ctx)).filter((s) => s !== '').join('\n\n');

// ---- the HTML part -----------------------------------------------------------------------------

/** `band`: inside a tinted section, where `t` is already the section's own colours and a framed block needs paper under it. */
type H = { t: Theme; font: string; ctx: RenderContext; d: Direction; band?: true };

const cell = (h: H, style: string, inner: string, attrs = ''): string =>
  `<td dir="${h.d.dir}" ${attrs} style="font-family:${h.font};text-align:${h.d.start};${style}">${inner}</td>`;
const table = (inner: string, style = '', attrs = ''): string =>
  `<table role="presentation" dir="rtl" width="100%" cellpadding="0" cellspacing="0" border="0" ${attrs} style="border-collapse:separate;${style}">${inner}</table>`;
const row = (inner: string): string => `<tr>${inner}</tr>`;
/** The same fonts in the fewest letters, for a list whose every cell has to name them (Outlook takes no font from a table). */
const ROW_FONTS = { [FONTS.modern]: 'Assistant,Heebo,Arial,sans-serif', [FONTS.classic]: "'Frank Ruhl Libre',David,serif" };
/**
 * A long list. Its direction, start side, ink and line height are said once, on the table, so a row carries only what a mail
 * program will not take from there: thirty rows, six times, have to stay under the size at which one cuts the message (L-16).
 */
const rowsTable = (h: H, inner: string): string => table(inner, `color:${h.t.ink};line-height:1.45;text-align:${h.d.start};`);
const rowCell = (h: H, style: string, inner: string, attrs = ''): string => `<td${attrs} style="font-family:${ROW_FONTS[h.font]};${style}">${inner}</td>`;
const rowTop = (inner: string): string => `<tr valign="top">${inner}</tr>`;
/** On a picture the line height is in pixels: L-11 reads any `height` of 1 as a hidden tracking pixel, and it should. */
const imageSize = (px: number, lh: number): string => `font-size:${px}px;line-height:${Math.round(px * lh)}px;`;
const size = (px: number, lh = 1.6): string => `font-size:${px}px;line-height:${lh};`;

/** The width inside the card's padding, and inside a framed block. */
const INNER = 544;
type PictureLook = { width: number; radius?: string; ink?: string; ground?: string; margin?: string };

/**
 * One picture. `width` is an attribute for Outlook and a ceiling for everything else; the height is left out on purpose,
 * so that a mail program that has not loaded the picture shows a line of words and not an empty box of its full size.
 * The font is set on the picture itself: that is what its words are drawn with.
 */
function pictureHtml(p: PictureFacts, alt: string, h: H, look: PictureLook): string {
  const { t, ctx } = h;
  const w = Math.min(look.width, p.width);
  const src = ctx.pictureSrc ? ctx.pictureSrc(p) : `cid:${cidOf(p.pictureId)}`;
  const ink = look.ink ?? t.muted, radius = look.radius ?? '8px', margin = look.margin ?? '0 auto';
  if (src === null) {
    return `<div style="margin:${margin};max-width:${w}px;box-sizing:border-box;padding:10px 14px;border:1px dashed ${ink};border-radius:${radius};${look.ground ? `background-color:${look.ground};` : ''}color:${ink};font-family:${h.font};${size(15, 1.5)}text-align:center;">${escapeHtml(alt)}</div>`;
  }
  return `<img src="${escapeHtml(src)}" width="${w}" alt="${escapeHtml(alt)}" style="display:block;width:100%;max-width:${w}px;height:auto;margin:${margin};border:0;border-radius:${radius};${look.ground ? `background-color:${look.ground};` : ''}color:${ink};font-family:${h.font};${imageSize(15, 1.5)}text-align:center;">`;
}
/** An empty place for a picture, drawn only in the gallery. */
const spotHtml = (h: H, dark: boolean, pad = 34): string => {
  const line = dark ? '#8f96a3' : h.t.accent;
  return `<div style="padding:${pad}px 0;text-align:center;border:2px dashed ${line};border-radius:8px;${dark ? '' : `background-color:${h.t.tint};`}">`
    + `<svg width="56" height="44" viewBox="0 0 56 44" fill="none" stroke="${line}" stroke-width="2.5" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2" width="52" height="40" rx="5"/><circle cx="16" cy="15" r="4.5"/><path d="M4 36l15-13 9 8 11-12 13 14"/></svg></div>`;
};
const linked = (inner: string, url: string): string =>
  (url === '' || inner === '' ? inner : `<a href="${escapeHtml(url)}" style="text-decoration:none;">${inner}</a>`);

/**
 * A picture beside words: side by side where there is room, the picture first and the words under it on a phone. The
 * order in the code is always picture, then words; `side` turns the direction of the ROW, so the reading order of a
 * screen reader and of a phone never changes.
 */
function besideHtml(h: H, side: 'start' | 'end', picture: string, pw: number, words: string, ww: number): string {
  const { d, t } = h;
  const rowDir = side === 'start' ? d.dir : d.dir === 'rtl' ? 'ltr' : 'rtl';
  const near = side === 'start' ? d.start : d.end;
  const gap = near === 'right' ? 'padding:0 14px 12px 0;' : 'padding:0 0 12px 14px;';
  const column = (w: number, pad: string, inner: string): string =>
    `<!--[if mso]><td width="${w}" valign="top"><![endif]--><div dir="${d.dir}" style="display:inline-block;width:100%;max-width:${w}px;vertical-align:top;font-family:${h.font};color:${t.ink};${size(16)}text-align:${d.start};"><div style="${pad}">${inner}</div></div><!--[if mso]></td><![endif]-->`;
  return `<div dir="${rowDir}" style="font-size:0;text-align:${near};"><!--[if mso]><table role="presentation" dir="${rowDir}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->`
    + `${column(pw, 'padding:0 0 12px 0;', picture)}${column(ww, gap, words)}<!--[if mso]></tr></table><![endif]--></div>`;
}

/** `edge`: the first block of the message, drawn from side to side of the card. */
function heroHtml(b: Extract<Block, { type: 'hero' }>, h: H, edge: boolean): string {
  const { t, ctx } = h;
  const p = (s: string): string => inlineHtml(personalise(s, ctx.person), { accent: kicker });
  if (b.look === 'side' || b.look === 'frame') return quietHero(b, h);
  const dark = b.look === 'dark', light = b.look === 'light';
  const ground = dark ? darkOf(t.accent) : light ? t.tint : t.accent;
  const ink = light ? t.accent : '#ffffff', kicker = dark ? mix(t.accent, '#ffffff', 0.72) : light ? t.muted : t.onAccent;
  const spot = !b.picture && ctx.spots?.has(b.id) === true;
  const tall = b.picture !== undefined || spot;
  const outer = edge ? '0' : '10px';
  const top = b.picture
    ? row(cell(h, `padding:0;background-color:${ground};border-radius:${edge ? 0 : '10px 10px 0 0'};`, pictureHtml(b.picture, personalise(b.picture.alt, ctx.person), h, { width: edge ? 600 : INNER, radius: edge ? '0' : '10px 10px 0 0', ink: kicker, ground, ...(ctx.pictureSrc?.(b.picture) === null ? { margin: '22px auto 0 auto' } : {}) }), `bgcolor="${ground}" align="center"`))
    : spot ? row(cell(h, `padding:22px 22px 0 22px;background-color:${ground};`, spotHtml(h, !light, 58), `bgcolor="${ground}"`)) : '';
  const line = (html: string, style: string): string => (html === '' ? '' : `<div style="${style}">${html}</div>`);
  return table(top + row(cell(h, `background-color:${ground};padding:${tall ? '26px 26px 36px 26px' : '34px 26px'};text-align:center;border-radius:${tall && !edge ? '0 0 10px 10px' : outer};`,
    line(p(b.kicker), `color:${kicker};${size(14)}letter-spacing:0;margin-bottom:8px;`)
    + `<h1 style="margin:0;color:${ink};${size(tall ? 33 : 30, 1.25)}font-weight:bold;">${p(b.title)}</h1>`
    + line(p(b.subtitle), `color:${light ? t.ink : ink};${size(17, 1.5)}margin-top:12px;`), `bgcolor="${ground}"`)), `background-color:${ground};border-radius:${outer};`);
}

/** The two openings without a coloured ground: `frame`, an invitation in a double line, and `side`, a title set like a newspaper's. */
function quietHero(b: Extract<Block, { type: 'hero' }>, h: H): string {
  const { t, ctx } = h;
  const p = (s: string): string => inlineHtml(personalise(s, ctx.person), { accent: t.accent });
  const frame = b.look === 'frame';
  const line = (html: string, style: string): string => (html === '' ? '' : `<div style="${style}">${html}</div>`);
  const spot = !b.picture && ctx.spots?.has(b.id) === true;
  const picture = b.picture ? pictureHtml(b.picture, personalise(b.picture.alt, ctx.person), h, { width: frame ? INNER - 60 : INNER })
    : spot ? spotHtml(h, false, 58) : '';
  const words = line(picture, 'margin-bottom:20px;')
    + line(p(b.kicker), `color:${frame ? t.muted : t.accent};${size(frame ? 15 : 14, 1.5)}${frame ? '' : 'font-weight:bold;'}margin-bottom:${frame ? 10 : 6}px;`)
    + `<h1 style="margin:0;color:${frame ? t.accent : t.ink};${size(frame ? 34 : 36, 1.2)}font-weight:bold;">${p(b.title)}</h1>`
    + line(p(b.subtitle), `color:${t.ink};${size(17, 1.5)}margin-top:12px;`);
  if (!frame) return table(row(cell(h, `padding:6px 0 18px 0;border-bottom:4px solid ${t.accent};`, words)));
  return table(row(cell(h, `background-color:${t.card};border:4px double ${t.accent};padding:34px 26px;text-align:center;`, words, `bgcolor="${t.card}"`)));
}

/** The title above a block's rows. */
const rowsTitle = (h: H, html: string): string => (html === '' ? '' : `<div style="color:${h.t.accent};${size(19, 1.35)}font-weight:bold;margin-bottom:8px;">${html}</div>`);

/** A price list as rows of words with the price at the far side: no dotted leaders, which a narrow screen breaks. */
function pricesHtml(b: Extract<Block, { type: 'prices' }>, h: H, p: (s: string) => string): string {
  const { t } = h;
  return rowsTitle(h, p(b.title)) + rowsTable(h, b.rows.map((r, i) => {
    const edge = `border-bottom:1px solid ${t.line};${i === 0 ? `border-top:2px solid ${t.accent};` : ''}`;
    return rowTop(rowCell(h, `padding:11px 0;${edge}font-size:16px;`,
      `<strong>${p(r.name)}</strong>${r.note === '' ? '' : `<div style="color:${t.muted};font-size:14px;">${p(r.note)}</div>`}`)
      + rowCell(h, `padding:11px ${h.d.start === 'right' ? '12px 11px 0' : '0 11px 12px'};${edge}color:${t.accent};font-size:17px;font-weight:bold;`, p(r.price) || '&nbsp;', ` align="${h.d.end}"${[...r.price].length <= 16 ? ' nowrap' : ''}`));
  }).join(''));
}
function detailsHtml(b: Extract<Block, { type: 'details' }>, h: H, p: (s: string) => string): string {
  const { t } = h;
  const labels = b.rows.some((r) => r.label !== '');
  const inner = rowsTitle(h, p(b.title)) + rowsTable(h, b.rows.map((r, i) => {
    const edge = i === 0 ? '' : `border-top:1px solid ${mix(t.line, t.accent, 0.12)};`;
    return rowTop((labels ? rowCell(h, `padding:8px 0;${edge}color:${t.accent};font-size:15px;font-weight:bold;`, p(r.label) || '&nbsp;', ' width="36%"') : '')
      + rowCell(h, `padding:8px ${labels ? (h.d.start === 'right' ? '14px 8px 0' : '0 8px 14px') : '0'};${edge}font-size:16px;`, p(r.value)));
  }).join(''));
  return table(row(cell(h, `background-color:${t.tint};border-radius:10px;padding:16px 20px;`, inner, `bgcolor="${t.tint}"`)));
}
function stepsHtml(b: Extract<Block, { type: 'steps' }>, h: H, p: (s: string) => string): string {
  const { t } = h;
  return rowsTitle(h, p(b.title)) + rowsTable(h, b.rows.map((r, i) => {
    const pad = i === b.rows.length - 1 ? 0 : 16;
    return rowTop(rowCell(h, `padding:0 0 ${pad}px 0;`,
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="34" align="center" bgcolor="${t.accent}" style="width:34px;padding:4px 0;background-color:${t.accent};border-radius:17px;color:${t.onAccent};font-family:${h.font};${size(17, 1.55)}font-weight:bold;text-align:center;">${i + 1}</td></tr></table>`, ' width="48"')
      + rowCell(h, `padding:4px 0 ${pad}px 0;font-size:16px;`, `<strong>${p(r.title)}</strong>${r.text === '' ? '' : `<div>${p(r.text)}</div>`}`));
  }).join(''));
}
/**
 * Side by side where there is room, and two by two on a phone. The share of the width is what puts them in one row; the least
 * width is what sends them to the next. It grows with the longest number, so a long one never runs into its neighbour.
 */
function statsHtml(b: Extract<Block, { type: 'stats' }>, h: H, p: (s: string) => string): string {
  const { t, d } = h;
  const n = b.rows.length, w = Math.floor(520 / n);
  const values = b.rows.map((r) => personalise(r.value, h.ctx.person).replaceAll('**', ''));
  const px = Math.max(...values.map((v) => [...v].length)) <= 6 ? 36 : 28;
  const least = Math.min(240, Math.max(120, 16 + Math.ceil(0.6 * px * Math.max(...values.flatMap((v) => v.split(/\s+/)).map((v) => [...v].length)))));
  return `<div style="font-size:0;text-align:center;"><!--[if mso]><table role="presentation" align="center" dir="${d.dir}" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->${b.rows.map((r) =>
    `<!--[if mso]><td width="${w}" valign="top"><![endif]--><div dir="${d.dir}" style="display:inline-block;width:${Math.floor(98 / n)}%;min-width:${least}px;vertical-align:top;font-family:${h.font};text-align:center;"><div style="padding:6px 8px 10px 8px;"><div style="color:${t.accent};${size(px, 1.2)}font-weight:bold;">${
      p(r.value)}</div><div style="color:${t.ink};${size(15, 1.4)}">${p(r.label)}</div></div></div><!--[if mso]></td><![endif]-->`).join('')}<!--[if mso]></tr></table><![endif]--></div>`;
}

function blockHtml(b: Block, h: H): string {
  const { t, ctx } = h;
  const p = (s: string, accent = t.accent): string => inlineHtml(personalise(s, ctx.person), { accent });
  const align = (a: 'start' | 'center'): string => `text-align:${a === 'center' ? 'center' : 'right'};`;
  const para = (html: string, style: string): string => (html === '' ? '' : `<div style="${style}">${html}</div>`);
  /** Framed blocks have no ground of their own on paper; in a tinted section they get one. */
  const paper = h.band ? `background-color:${t.tint};` : '';
  switch (b.type) {
    case 'hero': return heroHtml(b, h, false);
    case 'picture': {
      const w = { full: INNER, medium: 380, small: 200 }[b.size];
      return linked(pictureHtml(b.picture, personalise(b.picture.alt, ctx.person), h, { width: w }), b.url)
        + para(p(b.caption), `color:${t.muted};${size(14, 1.5)}text-align:center;margin-top:8px;`)
        + (b.url === '' ? '' : para(linkHtml(b.url, t.muted), `${size(13, 1.5)}text-align:center;margin-top:6px;`));
    }
    case 'pictureText': {
      const words = para(p(b.title), `color:${t.accent};font-weight:bold;${size(19, 1.35)}margin-bottom:6px;`) + p(b.text)
        + (b.url === '' ? '' : para(linkHtml(b.url, t.accent), `${size(14, 1.5)}margin-top:8px;`));
      const picture = b.picture ? linked(pictureHtml(b.picture, personalise(b.picture.alt, ctx.person), h, { width: 210, margin: '0' }), b.url)
        : ctx.spots?.has(b.id) ? spotHtml(h, false) : '';
      return picture === '' ? table(row(cell(h, `color:${t.ink};${size(16)}`, words))) : besideHtml(h, b.side, picture, 210, words, 308);
    }
    case 'heading': return b.level === 1
      ? `<h1 style="margin:0;color:${t.accent};${size(26, 1.3)}font-weight:bold;${align(b.align)}${b.look === 'rule' ? `border-bottom:3px solid ${t.accent};padding-bottom:8px;` : ''}">${p(b.text)}</h1>`
      : `<h2 style="margin:0;color:${t.accent};${size(20, 1.35)}font-weight:bold;${align(b.align)}${b.look === 'rule' ? `border-bottom:2px solid ${t.accent};padding-bottom:6px;` : ''}">${p(b.text)}</h2>`;
    case 'text': return para(p(b.text), `color:${t.ink};${size({ small: 14, normal: 16, large: 19 }[b.size])}${align(b.align)}`);
    case 'list': return table(b.items.map((item, i) => row(
      cell(h, `color:${t.accent};${size(16)}font-weight:bold;width:26px;padding:0 0 8px 0;`, b.style === 'number' ? `${i + 1}.` : b.style === 'check' ? '✓' : '•', 'valign="top" width="26"')
      + cell(h, `color:${t.ink};${size(16)}padding:0 0 8px 0;`, p(item), 'valign="top"'))).join(''));
    case 'button': return buttonHtml(b, h);
    case 'prices': return pricesHtml(b, h, p);
    case 'details': return detailsHtml(b, h, p);
    case 'steps': return stepsHtml(b, h, p);
    case 'stats': return statsHtml(b, h, p);
    case 'callout': {
      const tone = b.tone === 'accent' ? { bg: t.tint, bar: t.accent } : TONES[b.tone];
      return table(row(cell(h, `background-color:${tone.bg};border-right:4px solid ${tone.bar};padding:16px 18px;border-radius:6px;color:${t.ink};${size(16)}`,
        para(p(b.title, tone.bar), `color:${tone.bar};font-weight:bold;${size(17, 1.4)}margin-bottom:4px;`) + p(b.text, tone.bar), `bgcolor="${tone.bg}"`)));
    }
    case 'product': {
      const words = `<div style="${size(18, 1.4)}font-weight:bold;">${p(b.title)}</div>` + para(p(b.description), 'margin-top:4px;')
        + (b.price === '' ? '' : `<div style="margin-top:8px;"><span style="color:${t.accent};${size(20, 1.3)}font-weight:bold;">${p(b.price)}</span>`
          + `${b.oldPrice === '' ? '' : ` <span style="color:${t.muted};${size(14)}">במקום <s>${p(b.oldPrice)}</s></span>`}</div>`)
        + para(p(b.note), `color:${t.muted};${size(14)}margin-top:4px;`);
      const picture = b.picture ? pictureHtml(b.picture, personalise(b.picture.alt, ctx.person), h, { width: 170, margin: '0' })
        : ctx.spots?.has(b.id) ? spotHtml(h, false) : '';
      return table(row(cell(h, `${paper}padding:16px 18px;border:1px solid ${t.line};border-radius:8px;color:${t.ink};${size(15)}`,
        picture === '' ? words : besideHtml(h, 'start', picture, 170, words, 310))));
    }
    case 'coupon': return table(row(cell(h, `background-color:${t.tint};border:2px dashed ${t.accent};border-radius:8px;padding:18px;text-align:center;color:${t.ink};${size(15)}`,
      para(p(b.title), 'font-weight:bold;') + `<div style="color:${t.accent};${size(26, 1.4)}font-weight:bold;" dir="auto">${p(b.code)}</div>`
      + para(p(b.note), `color:${t.muted};${size(14)}`), `bgcolor="${t.tint}"`)));
    case 'event': {
      const line = (label: string, v: string): string => (v === '' ? '' : `<div><strong style="color:${t.accent};">${label}:</strong> ${p(v)}</div>`);
      return table(row(cell(h, `${paper}border:1px solid ${t.line};border-top:4px solid ${t.accent};border-radius:8px;padding:18px;color:${t.ink};${size(16, 1.7)}`,
        `<div style="${size(20, 1.35)}font-weight:bold;margin-bottom:6px;">${p(b.title)}</div>`
        + line('תאריך', b.date) + line('שעה', b.time) + line('מקום', b.place) + para(p(b.note), `color:${t.muted};${size(14)}margin-top:6px;`))));
    }
    case 'columns': {
      // Side by side where there is room, one under the other on a phone. Outlook knows neither, so it gets real table cells.
      const w = Math.floor(540 / b.columns.length);
      return `<div style="font-size:0;text-align:right;"><!--[if mso]><table role="presentation" dir="rtl" cellpadding="0" cellspacing="0" border="0"><tr><![endif]-->${b.columns.map((c) =>
        `<!--[if mso]><td width="${w}" valign="top"><![endif]--><div dir="rtl" style="display:inline-block;width:100%;max-width:${w}px;vertical-align:top;font-family:${h.font};color:${t.ink};${size(15)}text-align:right;"><div style="padding:0 0 10px 14px;">${
          para(p(c.title), `color:${t.accent};font-weight:bold;${size(16, 1.4)}margin-bottom:4px;`)}${p(c.text)}</div></div><!--[if mso]></td><![endif]-->`).join('')}<!--[if mso]></tr></table><![endif]--></div>`;
    }
    case 'quote': return table(row(cell(h, `border-right:3px solid ${t.accent};padding:4px 18px;color:${t.ink};${size(18)}`,
      `<em>${p(b.text)}</em>` + para(p(b.author), `color:${t.muted};${size(14)}margin-top:6px;`))));
    case 'divider': if (b.look === 'dots') return `<div style="color:${t.accent};${size(20, 1.4)}text-align:center;letter-spacing:0;">•&nbsp;&nbsp;&nbsp;•&nbsp;&nbsp;&nbsp;•</div>`;
      if (b.look === 'short') return `<table role="presentation" align="center" width="72" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;"><tr><td width="72" style="border-top:4px solid ${t.accent};${size(1, 1)}">&nbsp;</td></tr></table>`;
      return table(row(cell(h, `border-top:1px solid ${t.line};${size(1, 1)}`, '&nbsp;')));
    case 'spacer': return `<div style="height:${SPACE[b.size]}px;line-height:${SPACE[b.size]}px;font-size:1px;">&nbsp;</div>`;
    case 'file': {
      const got = ctx.files?.get(b.fileId) ?? lanePlaceholder(b.fileId, 'public-link');
      const way = (label: string, inner: string): string =>
        `<div style="margin-top:12px;"><strong style="color:${t.accent};">${escapeHtml(label)}:</strong><br>${inner}</div>`;
      return table(row(cell(h, `${paper}border:1px solid ${t.line};border-radius:8px;padding:18px;color:${t.ink};${size(15)}`,
        `<div style="${size(17, 1.4)}font-weight:bold;">הקובץ: ${escapeHtml(b.name)} <span style="color:${t.muted};font-weight:normal;" dir="ltr">(${escapeHtml(b.sizeText)})</span></div>`
        + way(AUDIENCE_LABEL['filtered-internet'], /^https?:\/\//i.test(got) ? linkHtml(got, t.accent) : escapeHtml(got).replaceAll('\n', '<br>'))
        + way(AUDIENCE_LABEL['email-only'], 'שלחו מייל ריק לכתובת הזו, והקובץ יישלח אליכם:<br>'
          + mailHtml(b.requestAddress, '', t.accent)))));
    }
  }
}

/** A mail link whose visible text is the address itself. */
const mailHtml = (address: string, subject: string, color: string): string =>
  `<a href="${escapeHtml(mailto(address, subject))}" dir="ltr" style="color:${color};text-decoration:underline;word-break:break-all;">${escapeHtml(address)}</a>`;
const mailto = (address: string, subject: string): string =>
  `mailto:${address}${subject === '' ? '' : `?subject=${encodeURIComponent(subject)}`}`;

function buttonHtml(b: Extract<Block, { type: 'button' }>, h: H): string {
  const { t, ctx } = h;
  const subject = personalise(b.replySubject, ctx.person);
  const href = b.action === 'link' ? b.url : mailto(ctx.replyAddress, subject);
  const solid = b.style === 'solid';
  const label = inlineHtml(personalise(b.label, ctx.person), { accent: solid ? t.onAccent : t.accent });
  const beneath = b.action === 'link' ? linkHtml(b.url, t.muted) : `${REPLY_HINT}, או כתבו אל ${mailHtml(ctx.replyAddress, subject, t.muted)}`;
  const wide = b.shape === 'wide';
  return `<table role="presentation" align="center"${wide ? ' width="100%"' : ''} cellpadding="0" cellspacing="0" border="0" style="margin:0 auto;"><tr>`
    + `<td align="center" bgcolor="${solid ? t.accent : t.card}" style="background-color:${solid ? t.accent : t.card};border:2px solid ${t.accent};border-radius:${b.shape === 'pill' ? 28 : wide ? 4 : 8}px;mso-padding-alt:12px 30px;">`
    + `<a href="${escapeHtml(href)}" style="display:${wide ? 'block' : 'inline-block'};padding:12px 30px;font-family:${h.font};${size(17, 1.4)}font-weight:bold;color:${solid ? t.onAccent : t.accent};text-decoration:none;">${label}</a></td></tr></table>`
    + `<div style="text-align:center;color:${t.muted};${size(13, 1.5)}margin-top:8px;font-family:${h.font};">${beneath}</div>`;
}

/** The same footer text every plain message carries, line for line, with its address made tappable. */
function footerHtml(footerText: string, h: H): string {
  const lines = footerText.replace(/^\s*--\s*\n/, '').trim().split('\n').map((line) => {
    const address = line.replace(/[\u200e\u200f]/g, '').trim();
    return /^[^\s@<>"]+@[^\s@<>"]+$/.test(address) ? mailHtml(address, '', h.t.muted) : escapeHtml(line);
  });
  return lines.join('<br>');
}

function logoHtml(logo: PictureFacts, h: H): string {
  const w = Math.max(1, Math.round(Math.min(220, logo.width, (90 * logo.width) / logo.height)));
  const style = `color:${h.t.accent};font-family:${h.font};${imageSize(20, 1.4)}font-weight:bold;`;
  const src = h.ctx.pictureSrc ? h.ctx.pictureSrc(logo) : `cid:${cidOf(logo.pictureId)}`;
  return src === null ? `<div style="${style}">${escapeHtml(h.ctx.brandName)}</div>`
    : `<img src="${escapeHtml(src)}" data-part="logo" width="${w}" alt="${escapeHtml(h.ctx.brandName)}" style="display:block;width:100%;max-width:${w}px;height:auto;margin:0 auto;border:0;${style}">`;
}

export type RenderHtmlInput = {
  design: EmailDesign; ctx: RenderContext;
  /** The exact `renderFooter` output. `null` only for the lint, which reads the body and the footer apart. */
  footerText: string | null;
  /** Shown above everything, inside the card (a test send's own notice). */
  noticeText?: string;
  subject?: string;
};

const runsToTheEdge = (b: Extract<Block, { type: 'hero' }>): boolean => b.look !== 'frame' && b.look !== 'side' && (b.picture !== undefined || b.look !== undefined);

export function renderDesignHtml(input: RenderHtmlInput): string {
  const { design: d, ctx } = input;
  const h: H = { t: themeFor(d.palette, d.accent), font: FONTS[d.font], ctx, d: HEBREW };
  const { t } = h;
  const shown = visibleBlocks(d, ctx.groupIds);
  // An opening banner with a picture (or in the dark look) runs from side to side of the card, straight under the business name.
  const opening = shown[0]?.type === 'hero' && runsToTheEdge(shown[0]) ? shown[0] : null;
  const blocks = opening ? shown.slice(1) : shown;
  /** Runs of neighbours on the same ground: a tinted run is a section from side to side of the card. */
  const runs: { band: boolean; blocks: Block[] }[] = [];
  for (const b of blocks) { const band = b.band === 'tint', last = runs.at(-1); if (last && last.band === band) last.blocks.push(b); else runs.push({ band, blocks: [b] }); }
  const tinted: H = { ...h, t: onTint(t), band: true };
  const section = (run: { band: boolean; blocks: Block[] }, i: number): string => {
    const inner = table(run.blocks.map((b, n) => row(cell(h, `padding:${n === 0 ? 0 : 18}px 0 0 0;`, blockHtml(b, run.band ? tinted : h)))).join('\n'));
    const top = i > 0 || run.band ? 24 : opening ? 24 : 14, bottom = i >= runs.length - 1 && !run.band ? 28 : 24;
    return row(run.band ? cell(h, `padding:${top}px 28px ${bottom}px 28px;background-color:${t.tint};`, inner, `bgcolor="${t.tint}"`) : cell(h, `padding:${top}px 28px ${bottom}px 28px;`, inner));
  };
  const preheader = personalise(d.preheader, ctx.person);
  const masthead = d.masthead && d.logo && ctx.brandName.trim() !== ''
    ? row(cell(h, `padding:20px 28px 16px 28px;border-top:5px solid ${t.accent};border-radius:12px 12px 0 0;text-align:center;`,
      // Up to 220 wide and 90 high, whichever comes first. Its words are the business name, in the size the name would have had.
      logoHtml(d.logo, h)))
    : d.masthead && ctx.brandName.trim() !== ''
    ? row(cell(h, `padding:20px 28px 14px 28px;border-top:5px solid ${t.accent};border-radius:12px 12px 0 0;text-align:center;color:${t.accent};${size(20, 1.4)}font-weight:bold;`, escapeHtml(ctx.brandName)))
    : row(cell(h, `border-top:5px solid ${t.accent};border-radius:12px 12px 0 0;${size(8, 1)}`, '&nbsp;'));
  const notice = input.noticeText
    ? row(cell(h, `padding:12px 28px;background-color:#fdf5e4;color:#5c3d00;${size(14)}`, escapeHtml(input.noticeText).replaceAll('\n', '<br>'), 'bgcolor="#fdf5e4"')) : '';
  const footer = input.footerText === null ? ''
    : row(cell(h, `padding:18px 28px 24px 28px;background-color:${mix(t.page, '#ffffff', 0.45)};border-top:1px solid ${t.line};border-radius:0 0 12px 12px;color:${t.muted};${size(13)}`, footerHtml(input.footerText, h), `bgcolor="${mix(t.page, '#ffffff', 0.45)}"`));
  return `<!DOCTYPE html>
<html lang="${h.d.lang}" dir="${h.d.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(input.subject ?? '')}</title></head>
<body dir="${h.d.dir}" bgcolor="${t.page}" style="margin:0;padding:0;background-color:${t.page};">
${preheader === '' ? '' : `<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:${t.page};">${escapeHtml(preheader)}</div>\n`}${table(row(`<td align="center" style="padding:20px 10px;">
<!--[if mso]><table role="presentation" align="center" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" dir="rtl" width="600" cellpadding="0" cellspacing="0" border="0" bgcolor="${t.card}" style="width:100%;max-width:600px;background-color:${t.card};border-radius:12px;border-collapse:separate;">
${masthead}
${notice}
${opening ? row(cell(h, 'padding:0;', heroHtml(opening, h, true))) : ''}
${runs.length === 0 ? section({ band: false, blocks: [] }, 0) : runs.map(section).join('\n')}
${footer}
</table>
<!--[if mso]></td></tr></table><![endif]--></td>`), `background-color:${t.page};`, `bgcolor="${t.page}"`)}
</body></html>`;
}
