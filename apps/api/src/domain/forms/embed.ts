/**
 * apps/api/src/domain/forms/embed.ts: the published form as plain HTML for the owner's own site.
 *
 * It posts to `/f/<token>`, where the reader sees the consent sentence from us and presses once more (`stamp.ts`). No
 * script and nothing loaded from us, so it works in any site builder that takes HTML, and shows nobody's visit to anybody.
 */
import type { FormPageWords } from '../../i18n/forms.he.ts';
import { themeFor } from '../design/theme.ts';
import type { FieldKind } from '../people/values.ts';
import type { FormContent } from './model.ts';
import { choiceInput, esc, fieldInput, type PageLook } from './render.ts';

export function embedHtml(i: { words: FormPageWords; content: FormContent; look: PageLook; fieldKinds: ReadonlyMap<string, FieldKind>; url: string; mailAddress: string }): string {
  const { words: w, content: c } = i;
  const t = themeFor(i.look.palette, i.look.accent);
  const box = 'display:block;width:100%;box-sizing:border-box;margin:4px 0 12px;padding:10px 12px;border:1px solid #868d9b;border-radius:8px;font:inherit';
  const mark = (required: boolean): string => (required ? '' : ` ${esc(w.optional)}`);
  const text = (name: string, label: string, required: boolean, attrs: string, extra = ''): string =>
    `  <label>${esc(label)}${mark(required)}<input name="${name}" ${attrs}${required ? ' required' : ''} style="${box}${extra}"></label>`;
  return [
    `<form action="${esc(i.url)}" method="post" accept-charset="utf-8" dir="${w.dir}" lang="${w.lang}" style="max-width:420px;font:16px/1.6 Arial,sans-serif;color:${t.ink}">`,
    `  <p style="margin:0 0 12px;font-size:20px;font-weight:bold;color:${t.accent}">${esc(c.title)}</p>`,
    text('email', w.email, true, 'type="email" maxlength="254" autocomplete="email"', ';direction:ltr;text-align:end'),
    ...c.fields.flatMap((f) => {
      if (f.kind === 'name') return [text('name', f.label, f.required, 'type="text" maxlength="100" autocomplete="name"')];
      const kind = i.fieldKinds.get(f.fieldId);
      return kind ? [text(fieldInput(f.fieldId), f.label, f.required, kind === 'date' ? 'type="date"' : 'type="text" maxlength="200"')] : [];
    }),
    ...(c.choice && c.choice.options.length > 0 ? [`  <p style="margin:0 0 4px">${esc(c.choice.label)}</p>`,
      ...c.choice.options.map((o) => `  <label style="display:block"><input type="checkbox" name="${choiceInput(o.groupId)}" value="1"> ${esc(o.label)}</label>`)] : []),
    `  <p style="margin:12px 0;font-size:14px">${c.consentTick ? `<label><input type="checkbox" name="consent" value="1" required> ${esc(c.consent)}</label>` : esc(c.consent)}</p>`,
    `  <p hidden><label>${esc(w.honeypot)}<input name="website" tabindex="-1" autocomplete="off"></label></p>`,
    `  <button type="submit" style="width:100%;padding:12px;border:0;border-radius:8px;background:${t.accent};color:${t.onAccent};font:inherit;font-weight:bold;cursor:pointer">${esc(c.button)}</button>`,
    `  <p style="margin:12px 0 0;font-size:14px">${esc(w.mailRoute)} <a href="mailto:${esc(i.mailAddress)}" dir="ltr">${esc(i.mailAddress)}</a></p>`,
    '</form>',
  ].join('\n');
}
