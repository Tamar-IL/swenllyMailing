/**
 * The one way a screen gets words. Each file of Hebrew has an English twin of the same shape; `english.ts` holds them together,
 * and a key missing there fails the type check.
 *
 * ADDING A FILE (say `heForms.ts`):
 *   1. write `enForms.ts` with the same exports;
 *   2. here: import `* as heForms`, add `forms: heForms` to `hebrew`, `forms` to the `export let` line and to `loadWords`;
 *   3. in `english.ts`: add `forms: enForms`.
 * A screen then says `import { forms as t } from '../i18n/index.ts'`. Importing a `he*`/`en*` file for its words from anywhere
 * else is refused by `test/i18n.arch.test.ts`, because those words would not change with the language.
 *
 * The exports are live bindings set once, before the app is imported (`main.tsx`), so reading `main.x.y` at module level works.
 * Hebrew is always in the bundle (it is the default); English is loaded only when chosen.
 */
import * as heMain from './he.ts';
import * as heAccount from './heAccount.ts';
import * as heApiDocs from './heApiDocs.ts';
import * as heAssistant from './heAssistant.ts';
import * as heCampaigns from './heCampaigns.ts';
import * as heDesigner from './heDesigner.ts';
import * as heFirstHour from './heFirstHour.ts';
import * as heFlows from './heFlows.ts';
import * as heForms from './heForms.ts';
import * as heGrowth from './heGrowth.ts';
import * as heHelp from './heHelp.ts';
import * as heIntegrations from './heIntegrations.ts';
import * as hePeople from './hePeople.ts';
import * as hePictures from './hePictures.ts';
import * as hePreferences from './hePreferences.ts';
import * as heReports from './heReports.ts';
import * as heRules from './heRules.ts';
import * as heSending from './heSending.ts';
import * as heSetup from './heSetup.ts';
import * as heWriting from './heWriting.ts';
import { applyLang, type Lang } from './lang.ts';

export const hebrew = {
  main: heMain, account: heAccount, assistantWords: heAssistant, campaigns: heCampaigns, designer: heDesigner,
  flows: heFlows, growth: heGrowth, help: heHelp, people: hePeople, pictures: hePictures, setupWords: heSetup,
  apiDocs: heApiDocs, forms: heForms, integrations: heIntegrations, reports: heReports, sending: heSending, writing: heWriting, preferences: hePreferences, firstHour: heFirstHour, conditions: heRules,
};
export type Dictionaries = typeof hebrew;

export let { main, account, assistantWords, campaigns, designer, flows, growth, help, people, pictures, setupWords, apiDocs, forms, integrations, reports, sending, writing, preferences, firstHour, conditions } = hebrew;

/** The English names of the ready designs, for whoever types English in the Hebrew screens. Fetched only then. */
export const englishGallery = async (): Promise<Dictionaries['designer']['gallery']> => (await import('./english.ts')).english.designer.gallery as Dictionaries['designer']['gallery'];

export async function loadWords(lang: Lang): Promise<void> {
  applyLang(lang);
  const chosen = lang === 'en' ? { ...hebrew, ...(await import('./english.ts')).english as unknown as Dictionaries } : hebrew;
  ({ main, account, assistantWords, campaigns, designer, flows, growth, help, people, pictures, setupWords, apiDocs, forms, integrations, reports, sending, writing, preferences, firstHour, conditions } = chosen);
}
