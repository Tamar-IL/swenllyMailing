/** Every English dictionary, loaded only when English is chosen. Its type is the check: a missing English word stops the build. */
import type { Dictionaries } from './index.ts';
import type { Words } from './words.ts';
import * as main from './en.ts';
import * as account from './enAccount.ts';
import * as assistantWords from './enAssistant.ts';
import * as campaigns from './enCampaigns.ts';
import * as designer from './enDesigner.ts';
import * as firstHour from './enFirstHour.ts';
import * as flows from './enFlows.ts';
import * as growth from './enGrowth.ts';
import * as help from './enHelp.ts';
import * as people from './enPeople.ts';
import * as pictures from './enPictures.ts';
import * as preferences from './enPreferences.ts';
import * as setupWords from './enSetup.ts';
import * as apiDocs from './enApiDocs.ts';
import * as forms from './enForms.ts';
import * as integrations from './enIntegrations.ts';
import * as reports from './enReports.ts';
import * as conditions from './enRules.ts';
import * as sending from './enSending.ts';
import * as writing from './enWriting.ts';

export const english: { [K in keyof Dictionaries]: Words<Dictionaries[K]> } = {
  main, account, assistantWords, campaigns, designer, flows, growth, help, people, pictures, setupWords,
  apiDocs, forms, integrations, reports, sending, writing, preferences, firstHour, conditions,
};
