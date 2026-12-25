/**
 * apps/api/src/domain/forms/embed.ts: the published form as plain HTML for the owner's own site.
 *
 * It posts to `/f/<token>`, where the reader sees the consent sentence from us and presses once more (`stamp.ts`). No
 * script and nothing loaded from us, so it works in any site builder that takes HTML, and shows nobody's visit to anybody.
 * The look stands in the elements themselves: a `<style>` would reach the rest of the owner's page.
 *
 * THE SITE'S CSS IS KEPT OUT. Without a script there is no shadow root to stand in, so every element says `!important` in its own
 * `style`, which no rule of a page can beat (`own`): first back to what the browser itself does, then what the form looks like.
 * An element here without `own` or `form` is open to the site, and may be hidden by it: the consent sentence as well as the button.
 */
import type { FormPageWords } from '../../i18n/forms.he.ts';
import { themeFor } from '../design/theme.ts';
import type { FieldKind } from '../people/values.ts';
import type { FormContent } from './model.ts';
import { choiceInput, esc, fieldInput, isLatin, type PageLook } from './render.ts';
import { CORNERS, FONTS, skinOf } from './skin.ts';

const important = (css: string): string => css.replace(/"/g, "'").split(';').filter((d) => d !== '').map((d) => `${d}!important`).join(';');
/** The browser's own look, then `css`. The mark of the focus is the browser's, too. */
const own = (css = ''): string => ` style="${important(`all:revert;direction:revert;${css}`)}"`;
/** For the form itself, which must not take the letters of the page either: nothing is inherited. */
const form = (dir: string, css: string): string => ` style="${important(`all:initial;display:block;direction:${dir};${css}`)}"`;

/** The box, the part with the title and the part with the inputs. `plain` has no box: it takes the ground of the page it is on. */
function shape(c: FormContent, look: PageLook): { box: string; head: string; body: string } {
  const { layout, corners } = c.look, k = skinOf(layout, look.palette, look.accent), r = CORNERS[corners].box;
  const ground = `background:${k.ground};border-radius:${r}px`;
  const one = (box: string): { box: string; head: string; body: string } => ({ box: `${ground};${box}`, head: '', body: '' });
  switch (layout) {
    case 'plain': return { box: '', head: `padding:0 0 12px;border-bottom:3px solid ${k.title}`, body: 'padding:14px 0 0' };
    case 'minimal': return one('padding:4px 0');
    case 'card': return one(`padding:22px;border:1px solid ${k.line};border-top:6px solid ${k.title}`);
    case 'framed': return one(`padding:24px;border:2px solid ${k.title};outline:1px solid ${k.title};outline-offset:-9px`);
    case 'soft': case 'dark': return one(`padding:24px;border:1px solid ${k.line}`);
    case 'bold': return one('padding:24px');
    case 'band': return { box: `${ground};border:1px solid ${k.line};overflow:hidden`, head: `padding:20px 22px;background:${k.head!.ground}`, body: 'padding:18px 22px 22px' };
    // Side by side where there is room for both, one above the other where there is not. No media query can stand in an attribute.
    case 'split': return { box: `${ground};border:1px solid ${k.line};overflow:hidden;display:flex;flex-wrap:wrap`, head: `flex:2 1 200px;padding:24px 22px;background:${k.head!.ground}`, body: 'flex:3 1 280px;padding:20px 22px 22px' };
  }
}

export function embedHtml(i: { words: FormPageWords; content: FormContent; look: PageLook; fieldKinds: ReadonlyMap<string, FieldKind>; url: string; mailAddress: string }, mark: string): string {
  const { words: w, content: c } = i;
  const t = themeFor(i.look.palette, i.look.accent), k = skinOf(c.look.layout, i.look.palette, i.look.accent), at = shape(c, i.look), radius = CORNERS[c.look.corners].field, size = c.look.big ? 18 : 16;
  const line = c.look.layout === 'minimal' ? `border:0;border-bottom:2px solid ${k.field};border-radius:0` : `border:1px solid ${k.field};border-radius:${radius}px`;
  const box = `display:block;width:100%;box-sizing:border-box;margin:4px 0 12px;padding:10px 12px;${line};background:#fff;color:${t.ink};font:inherit`;
  const small = (required: boolean): string => (required ? '' : ` ${esc(w.optional)}`);
  const text = (name: string, label: string, required: boolean, attrs: string, extra = ''): string =>
    `  <label${own()}>${lines(label)}${small(required)}<input name="${name}" ${attrs}${required ? ' required' : ''}${own(box + extra)}></label>`;
  const br = (s: string): string => esc(s).replace(/\n/g, `<br${own()}>`);
  const lines = (s: string): string => (isLatin(s) ? `<bdi dir="ltr"${own()}>${br(s)}</bdi>` : br(s));
  const tick = (name: string, attrs = ''): string => `<input type="checkbox" name="${name}" value="1"${attrs}${own()}>`;
  const headInk = k.head?.ink ?? k.title;
  return [
    `<!-- swenlly form ${mark} -->`,
    `<form action="${esc(i.url)}" method="post" accept-charset="utf-8" dir="${w.dir}" lang="${w.lang}"${form(w.dir, `box-sizing:border-box;max-width:${c.look.layout === 'split' ? 680 : 440}px;${at.box}${at.box ? ';' : ''}font:${size}px/1.6 ${FONTS[i.look.font]};overflow-wrap:anywhere;color:${k.ink}`)}>`,
    `  <div${own(`box-sizing:border-box;${at.head}${at.head ? ';' : ''}${c.look.align === 'center' ? 'text-align:center;' : ''}color:${k.head?.ink ?? k.ink}`)}>`,
    `  <p${own(`margin:0;font-size:${size + 6}px;line-height:1.3;font-weight:bold;color:${headInk}`)}>${lines(c.title)}</p>`,
    ...(c.intro ? [`  <p${own('margin:6px 0 0')}>${lines(c.intro)}</p>`] : []),
    '  </div>',
    `  <div${own(`box-sizing:border-box;${at.body || 'padding:14px 0 0'}`)}>`,
    text('email', w.email, true, 'type="email" maxlength="254" autocomplete="email"', ';direction:ltr;text-align:end'),
    ...c.fields.flatMap((f) => {
      if (f.kind === 'name') return [text('name', f.label, f.required, 'type="text" maxlength="100" autocomplete="name"')];
      const kind = i.fieldKinds.get(f.fieldId);
      return kind ? [text(fieldInput(f.fieldId), f.label, f.required, kind === 'date' ? 'type="date"' : 'type="text" maxlength="200"')] : [];
    }),
    ...(c.choice && c.choice.options.length > 0 ? [`  <p${own('margin:0 0 4px')}>${lines(c.choice.label)}</p>`,
      ...c.choice.options.map((o) => `  <label${own('display:block')}>${tick(choiceInput(o.groupId))} ${lines(o.label)}</label>`)] : []),
    `  <p${own(`margin:12px 0;font-size:${size - 2}px`)}>${c.consentTick ? `<label${own()}>${tick('consent', ' required')} ${lines(c.consent)}</label>` : lines(c.consent)}</p>`,
    `  <p hidden${own('display:none')}><label>${esc(w.honeypot)}<input name="website" tabindex="-1" autocomplete="off"></label></p>`,
    `  <button type="submit"${own(`box-sizing:border-box;width:100%;padding:12px;border:0;border-radius:${radius}px;background:${k.button};color:${k.buttonInk};font:inherit;font-weight:bold;cursor:pointer`)}>${lines(c.button)}</button>`,
    `  <p${own(`margin:12px 0 0;font-size:${size - 2}px`)}>${esc(w.mailRoute)} <a href="mailto:${esc(i.mailAddress)}" dir="ltr"${own(`color:${k.link}`)}>${esc(i.mailAddress)}</a></p>`,
    '  </div>',
    '</form>',
  ].join('\n');
}
