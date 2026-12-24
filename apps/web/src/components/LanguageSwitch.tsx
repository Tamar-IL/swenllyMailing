/** "עברית | English". Each name is written in its own language, so it is found whichever one the screen is in. */
import { useId, useState } from 'react';
import { main as he } from '../i18n/index.ts';
import { currentLang, dirOf, LANG_NAMES, type Lang } from '../i18n/lang.ts';
import { chooseLang } from '../lib/language.ts';

const LANGS: Lang[] = ['he', 'en'];

export function LanguageSwitch({ signedIn, className = 'lang-switch' }: { signedIn: boolean; className?: string }) {
  const name = useId();
  const [busy, setBusy] = useState(false);
  return (
    <fieldset className={className} disabled={busy}>
      <legend>{he.language.legend}</legend>
      {LANGS.map((l) => (
        <label key={l}>
          <input type="radio" name={name} checked={currentLang() === l} onChange={() => { setBusy(true); void chooseLang(l, signedIn); }} />
          <span lang={l} dir={dirOf(l)}>{LANG_NAMES[l]}</span>
        </label>
      ))}
    </fieldset>
  );
}
