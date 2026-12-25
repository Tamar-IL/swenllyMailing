/**
 * apps/api/src/domain/forms/popup.ts: a form that appears on the owner's own site: in the middle, in a corner, or as a bar.
 *
 * ONE PIECE OF CODE, PASTED ONCE, WITH EVERYTHING IN IT. We do not offer a script served by us: behind a filter our address may be
 * closed while the owner's site is open; every page view on the site would reach us; and whoever broke into us would be inside
 * every such site. The price is that a change needs a new paste, and the screen says so (`service.ts`, `lastCopied`).
 *
 * WHERE THE OWNER'S WORDS LAND. In a tree of plain data, written as JSON inside the script (`inScript`) and made into text nodes by
 * the browser. They are never HTML. The one place where they are is the preview, through `esc`.
 */
import { createHash } from 'node:crypto';
import type { FormPageWords } from '../../i18n/forms.he.ts';
import { israelLocalToUtc } from '../broadcast/pace.ts';
import { themeFor } from '../design/theme.ts';
import type { FieldKind } from '../people/values.ts';
import { appears, type FormContent } from './model.ts';
import { POPUP_RUNTIME } from './popup.runtime.ts';
import { choiceInput, esc, fieldInput, isLatin, type PageLook } from './render.ts';
import { CORNERS, FONTS, skinOf } from './skin.ts';

/** A logo or a picture up to this size goes inside the code. A bigger one stays on the form's page: loading it from us would show us who visits the site. */
export const INLINE_PICTURE_MAX = 24_000;

export type Node = string | [tag: string, attributes: Record<string, string>, ...children: Node[]];
export type SnippetInput = {
  words: FormPageWords; content: FormContent;
  /** `logoSrc` and `pictureSrc` are `data:` addresses here, or null. */
  look: PageLook; business: string; fieldKinds: ReadonlyMap<string, FieldKind>; url: string; mailAddress: string; token: string;
};

/** The form as data. `bar` puts the consent sentence before the inputs, which stand in one row with the button. */
export function popupTree(i: SnippetInput): Node {
  const { words: w, content: c } = i, kind = c.place.kind;
  const say = (s: string): Node => (isLatin(s) ? ['bdi', { dir: 'ltr' }, s] : s);
  const input = (name: string, label: string, required: boolean, attrs: Record<string, string>): Node =>
    ['label', { class: 'f' }, ['span', {}, say(label), ...(required ? [] : [` ${w.optional}`])], ['input', { name, ...attrs, ...(required ? { required: '' } : {}) }]];
  const tick = (name: string, text: string, required = false): Node =>
    ['label', { class: 'c' }, ['input', { type: 'checkbox', name, value: '1', ...(required ? { required: '' } : {}) }], ['span', {}, say(text)]];
  const consent: Node = c.consentTick ? ['div', { class: 'n' }, tick('consent', c.consent, true)] : ['p', { class: 'n' }, say(c.consent)];
  const fields: Node[] = [
    input('email', w.email, true, { type: 'email', maxlength: '254', autocomplete: 'email' }),
    ...c.fields.flatMap((f): Node[] => {
      if (f.kind === 'name') return [input('name', f.label, f.required, { type: 'text', maxlength: '100', autocomplete: 'name' })];
      const k = i.fieldKinds.get(f.fieldId);
      return k ? [input(fieldInput(f.fieldId), f.label, f.required, k === 'date' ? { type: 'date' } : { type: 'text', maxlength: '200' })] : [];
    }),
    ...(c.choice && c.choice.options.length > 0 ? [['fieldset', { class: 'g' }, ['legend', {}, say(c.choice.label)], ...c.choice.options.map((o) => tick(choiceInput(o.groupId), o.label))] satisfies Node] : []),
  ];
  const last: Node[] = [['div', { class: 'hp', 'aria-hidden': 'true' }, ['label', {}, w.honeypot, ['input', { name: 'website', tabindex: '-1', autocomplete: 'off' }]]], ['button', { class: 'go', type: 'submit' }, say(c.button)]];
  const picture = c.look.layout === 'split' && kind === 'popup' ? i.look.pictureSrc : null;
  return [kind === 'popup' ? 'dialog' : 'section', { class: `o k-${kind} l-${c.look.layout}${picture ? ' has-pic' : ''}`, dir: w.dir, lang: w.lang, 'aria-labelledby': 't', ...(kind === 'popup' ? { 'aria-modal': 'true' } : {}) },
    ['button', { class: 'x', type: 'button', 'aria-label': w.close, title: w.close }, '\u00d7'],
    ...(picture ? [['img', { class: 'pic', src: picture, alt: '' }] satisfies Node] : []),
    ['div', { class: 'hd' },
      ...(i.look.logoSrc && kind !== 'bar' ? [['img', { class: 'lg', src: i.look.logoSrc, alt: i.business }] satisfies Node] : []),
      // Said once by a screen reader when a form that takes no focus appears (the runtime writes the title into it).
      ...(kind === 'popup' ? [] : [['div', { class: 'hp', role: 'status' }] satisfies Node]),
      ['h2', { id: 't', tabindex: '-1' }, say(c.title)], ...(c.intro ? [['p', { class: 'i' }, say(c.intro)] satisfies Node] : [])],
    ['div', { class: 'bd' },
      ['form', { action: i.url, method: 'post', 'accept-charset': 'utf-8' }, ...(kind === 'bar' ? [consent, ...fields, ...last] : [...fields, consent, ...last])],
      ...(kind === 'bar' ? [] : [['p', { class: 'm' }, `${w.mailRoute} `, ['a', { href: `mailto:${i.mailAddress}`, dir: 'ltr' }, i.mailAddress]] satisfies Node])]];
}

/** In px only: the letters of the site are not ours to measure by, and the runtime makes every px larger where a phone shows the page shrunk (`grown`). */
export function popupCss(i: Pick<SnippetInput, 'content' | 'look'>): string {
  const { look: L, place: P } = i.content;
  const t = themeFor(i.look.palette, i.look.accent), k = skinOf(L.layout, i.look.palette, i.look.accent), c = CORNERS[L.corners];
  const s = L.big ? 18 : 16, bar = P.kind === 'bar', ground = k.head ?? null;
  const at = P.kind === 'corner' ? `bottom:16px;${P.side}:16px;width:min(${L.big ? 380 : 340}px,calc(100% - 24px))` : bar ? `left:0;right:0;${P.edge}:0;width:100%` : `inset:0;margin:auto;width:min(${L.layout === 'split' ? 660 : L.big ? 520 : 440}px,calc(100% - 24px));height:fit-content`;
  const pad = bar ? '14px 20px' : '22px 24px';
  const rules = [
    '*{box-sizing:border-box}',
    `.o{position:fixed;${at};display:block;z-index:2147483600;max-width:none;max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);overflow:auto;overscroll-behavior:contain;-webkit-text-size-adjust:100%;text-size-adjust:100%;padding:0;border:0;border-radius:${bar ? 0 : c.box}px;background:${k.ground};color:${k.ink};font:${s}px/1.5 ${FONTS[i.look.font]};text-align:start;box-shadow:0 ${bar && P.edge === 'bottom' ? '-' : ''}6px 40px rgba(13,15,20,.28)}`,
    '.o::backdrop{background:rgba(13,15,20,.58)}.old{box-shadow:0 0 0 200vmax rgba(13,15,20,.58)}',
    `.hd{padding:${pad}${ground ? `;background:${ground.ground};color:${ground.ink}` : ';padding-block-end:0'}}.bd{padding:${pad}}`,
    `h2{margin:0;padding-inline-end:36px;font-size:${bar ? s + 3 : L.big ? 30 : 24}px;line-height:1.25;font-weight:700;color:${ground ? ground.ink : k.title};outline:0;overflow-wrap:anywhere}`,
    '.i,.n{white-space:pre-line;overflow-wrap:anywhere}.i{margin:8px 0 0}form,p{margin:0}',
    `.lg{display:block;max-width:180px;max-height:64px;margin:0 0 12px${k.ground === '#ffffff' && !ground ? '' : `;background:#fff;padding:6px 10px;border-radius:${Math.min(c.field, 10)}px`}}`,
    `label,legend{display:block;padding:0;font-size:${s - 1}px;font-weight:600}.f{margin:0 0 12px}.g{border:0;margin:0 0 10px;padding:0;min-width:0}`,
    `.f input{display:block;width:100%;height:${L.big ? 52 : 44}px;margin:4px 0 0;padding:0 14px;border:1px solid ${k.field};border-radius:${c.field}px;background:#fff;color:${t.ink};font:inherit;font-weight:400}`,
    // iOS enlarges the whole page for an input with letters under 16px.
    '.f input[type=email]{direction:ltr;text-align:end}',
    `.c{display:flex;align-items:flex-start;gap:10px;padding:4px 0;font-weight:400;cursor:pointer}.c input{flex:none;width:20px;height:20px;margin:2px 0 0;accent-color:${t.accent}}`,
    `.n{margin:0 0 12px;padding:10px 12px;border-radius:${Math.min(c.field, 12)}px;background:${k.note};font-size:${s - 2}px}.n .c{padding:0;font-size:inherit}`,
    `.go{display:block;width:100%;min-height:${L.big ? 56 : 48}px;padding:8px 18px;border:0;border-radius:${c.field}px;background:${k.button};color:${k.buttonInk};font:inherit;font-weight:700;cursor:pointer}.go:hover{background:${k.hover}${k.button === '#ffffff' || L.layout === 'dark' ? '' : ';color:#fff'}}`,
    `.m{margin:14px 0 0;font-size:${s - 2}px;color:${k.muted}}.m a{color:${k.link};font-weight:600;overflow-wrap:anywhere;display:inline-block}`,
    // Over the head: it takes the colour of what is behind it. 44px, for a thumb.
    `.x{position:absolute;inset-block-start:4px;inset-inline-end:4px;z-index:1;width:44px;height:44px;padding:0;border:0;border-radius:50%;background:none;color:${ground ? ground.ink : k.ink};font:26px/1 Arial,sans-serif;cursor:pointer}`,
    `:is(input,button,a):focus-visible{outline:3px solid ${k.focus};outline-offset:2px}.x:focus-visible{outline-color:${ground ? ground.ink : k.focus};outline-offset:-4px}`,
    '.hp{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}',
    ...(L.align === 'center' ? ['.hd,.m{text-align:center}h2{padding-inline:36px}.lg{margin-inline:auto}'] : []),
    ...(L.layout === 'card' ? [`.o{border-block-start:6px solid ${k.title}}`] : []),
    ...(L.layout === 'plain' ? [`.hd{padding-block-end:12px;border-block-end:3px solid ${k.title}}`] : []),
    ...(L.layout === 'framed' ? [`.o{border:2px solid ${k.title};outline:1px solid ${k.title};outline-offset:${bar ? -8 : -9}px}`] : []),
    ...(L.layout === 'soft' || L.layout === 'dark' ? [`.o{border:1px solid ${k.line}}`] : []),
    ...(L.layout === 'minimal' ? ['.f input{border-width:0 0 2px;border-radius:0;padding:0 2px}.n{padding:0}'] : []),
    ...(P.kind === 'popup' && L.layout === 'split' ? [
      '.pic{display:block;width:100%;height:150px;object-fit:cover}',
      '@media (min-width:641px){.o{display:grid;grid-template-columns:2fr 3fr}.hd{display:flex;flex-direction:column;justify-content:center}h2{padding:0}.bd{padding-block-start:46px}'
      + `.x{color:${k.ink}}.x:focus-visible{outline-color:${k.focus}}.has-pic{grid-template-rows:auto 1fr}.pic{grid-row:1/3;height:0;min-height:100%}.has-pic .hd,.has-pic .bd{grid-column:2}.has-pic .hd{padding-inline-end:48px}.has-pic .bd{padding-block-start:18px}.has-pic .x{color:${ground?.ink ?? k.ink}}}`,
    ] : []),
    ...(bar ? [
      '.k-bar{max-height:70vh}.hd,.bd{max-width:1080px;margin:auto}.hd{padding-block-end:0}.i{margin:2px 0 0}h2{display:inline}'
      + 'form{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}.f{flex:1 1 180px;margin:0}.g,.n{flex:1 1 100%;margin:0}.n{padding:0;background:none}.go{flex:0 1 auto;width:auto}',
      // A head of its own colour would be a stripe across the whole screen: the bar takes that colour whole.
      ...(ground ? [`.o{background:${ground.ground};color:${ground.ink}}.hd{background:none}.go{background:#fff;color:${t.accent}}.go:hover{background:${t.tint};color:${t.accent}}:is(input,button,a):focus-visible{outline-color:#fff}`] : []),
      '@media (max-width:640px){.go{flex:1 1 100%}}',
      '@media (min-width:900px){.o{display:flex;align-items:center;gap:32px;padding-inline:max(20px,calc(50% - 540px))}.hd,.bd{margin:0;padding-inline:0}.hd{flex:1 1 0;padding-block-end:14px}.bd{flex:2 1 0;padding-inline-end:44px}h2{padding:0}}',
    ] : []),
    '@media (max-width:640px){.hd,.bd{padding-inline:18px}}',
    `@media (prefers-reduced-motion:no-preference){.o{animation:in .22s ease-out}@keyframes in{from{opacity:0;transform:translateY(${bar && P.edge === 'top' ? '-' : ''}14px)}}}`,
    '@media print{.o{display:none}}',
  ];
  return rules.join('');
}

/** A value inside an inline `<script>`: nothing in it can end the script, open a comment, or break a line, whoever pastes it where. */
export const inScript = (v: unknown): string =>
  JSON.stringify(v).replace(/[<>&\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff`]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

const day = (iso: string, plus: number): number => { const [y, m, d] = iso.split('-').map(Number) as [number, number, number]; return israelLocalToUtc(y, m, d + plus, 0).getTime(); };

/** Everything the code says and does, as one value: the code is this and the fixed text of the runtime. */
function dataOf(i: SnippetInput): Record<string, unknown> {
  const p = i.content.place;
  return {
    id: i.token.slice(0, 8), url: i.url, modal: p.kind === 'popup', after: p.after, scroll: p.scroll, leave: p.leave, again: p.again, days: p.days,
    computer: p.computer, phone: p.phone, only: p.only, not: p.not, from: p.from ? day(p.from, 0) : 0, until: p.until ? day(p.until, 1) : 0, tree: popupTree(i), css: popupCss(i),
  };
}

export type SiteCode = { html: string; /** For a site with a strict policy: the script's own hash. `null`: no script in it. */ scriptHash: string | null };
export function popupCode(i: SnippetInput, mark: string): SiteCode {
  if (!appears(i.content.place.kind)) throw new Error('popupCode: a form that does not appear by itself');
  const script = `(function(D){'use strict';${POPUP_RUNTIME.trimEnd()}\n})(${inScript(dataOf(i))});`;
  return {
    html: `<!-- swenlly form ${mark} -->\n<script>${script}</script>\n<noscript><a href="${esc(i.url)}">${esc(i.content.title)}</a></noscript>`,
    scriptHash: `sha256-${createHash('sha256').update(script, 'utf8').digest('base64')}`,
  };
}

/**
 * Names the owner's side of the code: words, questions, look, settings. Not our runtime: a release of ours alone never tells an
 * owner to paste again. When it must (a fault in the runtime or in the plain HTML), `CODE_EPOCH` goes up.
 *  2: the plain HTML form could be hidden by the site's CSS, and the others were tiny on a phone showing a site made for desktops.
 */
const CODE_EPOCH = 2;
export function codeMark(i: SnippetInput): string {
  const { groupIds: _groups, thanksTitle: _title, thanksText: _text, place, look, ...said } = i.content;
  const part = {
    said, look: { ...i.look, layout: look.layout, big: look.big, corners: look.corners, align: look.align }, url: i.url, mail: i.mailAddress, kinds: i.content.fields.map((f) => (f.kind === 'field' ? i.fieldKinds.get(f.fieldId) ?? '' : '')),
    // What does not reach the code of this kind is not a change of it.
    place: appears(place.kind) ? place : 'inline', business: i.look.logoSrc ? i.business : '',
  };
  return createHash('sha256').update(JSON.stringify([CODE_EPOCH, part])).digest('hex').slice(0, 8);
}

// ---- the preview ---------------------------------------------------------------------------------

const VOID = new Set(['img', 'input']);
export const toHtml = (n: Node): string => {
  if (typeof n === 'string') return esc(n);
  const [tag, attributes, ...children] = n;
  const attrs = Object.entries(attributes).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  return VOID.has(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${children.map(toHtml).join('')}</${tag}>`;
};

/** A quiet drawing of somebody's site, without a word, so the form is seen where it will stand. */
const SITE_CSS = `body{margin:0;background:#fff}.site{max-width:960px;margin:auto;padding:24px}.site i{display:block;background:#e7eaef;border-radius:6px;margin:0 0 16px}
.s1{height:36px;width:34%}.s2{height:170px}.s3{height:14px;width:92%}.s4{height:14px;width:78%}.sg{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.sg i{height:110px}`;
const SITE = '<div class="site" aria-hidden="true"><i class="s1"></i><i class="s2"></i><i class="s3"></i><i class="s4"></i>@<div class="sg"><i></i><i></i><i></i></div><i class="s3"></i><i class="s4"></i><i class="s3"></i></div>';

/** On a drawing of a site. For the editor's sandboxed frame, whose policy allows inline style and no script. */
export function sitePreview(i: SnippetInput, embedded: string | null): string {
  const popup = embedded === null;
  const shade = i.content.place.kind === 'popup' ? '<div style="position:fixed;inset:0;background:rgba(13,15,20,.58)"></div>' : '';
  return `<!doctype html>
<html lang="${i.words.lang}" dir="${i.words.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(i.content.title)}</title><style>${SITE_CSS}${popup ? `${popupCss(i)}*{animation:none!important}` : ''}</style></head>
<body>${SITE.replace('@', () => (popup ? '' : `<div style="margin:0 0 20px">${embedded}</div>`))}${popup ? `${shade}${toHtml(popupTree(i)).replace(/^<dialog/, '<dialog open')}` : ''}</body></html>`;
}
