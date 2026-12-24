/**
 * apps/api/src/domain/forms/embed.ts: the published form as plain HTML for the owner's own site.
 *
 * It posts to `/f/<token>`, where the reader sees the consent sentence from us and presses once more (`stamp.ts`). No
 * script and nothing loaded from us, so it works in any site builder that takes HTML, and shows nobody's visit to anybody.
 * The look stands in the elements themselves: a `<style>` would reach the rest of the owner's page.
 */
import type { FormPageWords } from '../../i18n/forms.he.ts';
import { themeFor } from '../design/theme.ts';
import type { FieldKind } from '../people/values.ts';
import type { FormContent } from './model.ts';
import { choiceInput, esc, fieldInput, type PageLook } from './render.ts';
import { CORNERS, FONTS, skinOf } from './skin.ts';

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
    `  <label>${esc(label)}${small(required)}<input name="${name}" ${attrs}${required ? ' required' : ''} style="${box}${extra}"></label>`;
  const lines = (s: string): string => esc(s).replace(/\n/g, '<br>');
  const headInk = k.head?.ink ?? k.title;
  return [
    `<!-- swenlly form ${mark} -->`,
    `<form action="${esc(i.url)}" method="post" accept-charset="utf-8" dir="${w.dir}" lang="${w.lang}" style="box-sizing:border-box;max-width:${c.look.layout === 'split' ? 680 : 440}px;${at.box}${at.box ? ';' : ''}font:${size}px/1.6 ${FONTS[i.look.font].replace(/"/g, '&quot;')};color:${k.ink}">`,
    `  <div style="box-sizing:border-box;${at.head}${at.head ? ';' : ''}${c.look.align === 'center' ? 'text-align:center;' : ''}color:${k.head?.ink ?? k.ink}">`,
    `  <p style="margin:0;font-size:${size + 6}px;line-height:1.3;font-weight:bold;color:${headInk}">${esc(c.title)}</p>`,
    ...(c.intro ? [`  <p style="margin:6px 0 0;color:inherit">${lines(c.intro)}</p>`] : []),
    '  </div>',
    `  <div style="box-sizing:border-box;${at.body || 'padding:14px 0 0'}">`,
    text('email', w.email, true, 'type="email" maxlength="254" autocomplete="email"', ';direction:ltr;text-align:end'),
    ...c.fields.flatMap((f) => {
      if (f.kind === 'name') return [text('name', f.label, f.required, 'type="text" maxlength="100" autocomplete="name"')];
      const kind = i.fieldKinds.get(f.fieldId);
      return kind ? [text(fieldInput(f.fieldId), f.label, f.required, kind === 'date' ? 'type="date"' : 'type="text" maxlength="200"')] : [];
    }),
    ...(c.choice && c.choice.options.length > 0 ? [`  <p style="margin:0 0 4px">${esc(c.choice.label)}</p>`,
      ...c.choice.options.map((o) => `  <label style="display:block"><input type="checkbox" name="${choiceInput(o.groupId)}" value="1"> ${esc(o.label)}</label>`)] : []),
    `  <p style="margin:12px 0;font-size:${size - 2}px;color:inherit">${c.consentTick ? `<label><input type="checkbox" name="consent" value="1" required> ${lines(c.consent)}</label>` : lines(c.consent)}</p>`,
    `  <p hidden><label>${esc(w.honeypot)}<input name="website" tabindex="-1" autocomplete="off"></label></p>`,
    `  <button type="submit" style="width:100%;padding:12px;border:0;border-radius:${radius}px;background:${k.button};color:${k.buttonInk};font:inherit;font-weight:bold;cursor:pointer">${esc(c.button)}</button>`,
    `  <p style="margin:12px 0 0;font-size:${size - 2}px;color:inherit">${esc(w.mailRoute)} <a href="mailto:${esc(i.mailAddress)}" dir="ltr" style="color:${k.link}">${esc(i.mailAddress)}</a></p>`,
    '  </div>',
    '</form>',
  ].join('\n');
}
