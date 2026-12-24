/**
 * The language a person chose for the screens (`users.ui_lang`). It belongs to the person, not to a business, so it is read and
 * written by the system role, always for the signed-in user's own id. It never decides anything a reader receives.
 */
import type { Db } from '../../db/pool.ts';
import type { Lang } from '../../i18n/lang.ts';

export const readUiLang = (db: Db, userId: string): Promise<Lang | null> => db.withSystem(async (tx) =>
  (await tx.query<{ ui_lang: Lang | null }>('SELECT ui_lang FROM users WHERE id = $1', [userId])).rows[0]?.ui_lang ?? null);

/**
 * For mail to an owner or team member, by the address it goes to: their saved screen language, and Hebrew with none. An
 * address with no account yet (an invitation) takes `noAccount`, the language of whoever caused the mail.
 */
export const uiLangOfAddress = (db: Db, email: string, noAccount: Lang = 'he'): Promise<Lang> => db.withSystem(async (tx) => {
  const u = (await tx.query<{ ui_lang: Lang | null }>('SELECT ui_lang FROM users WHERE lower(email) = lower($1) LIMIT 1', [email])).rows[0];
  return u ? u.ui_lang ?? 'he' : noAccount;
});

export const writeUiLang = (db: Db, userId: string, lang: Lang): Promise<void> => db.withSystem(async (tx) => {
  await tx.query('UPDATE users SET ui_lang = $2 WHERE id = $1', [userId, lang]);
});
