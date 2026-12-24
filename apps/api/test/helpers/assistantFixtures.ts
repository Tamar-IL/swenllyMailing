/**
 * apps/api/test/helpers/assistantFixtures.ts — the fixture table of the assistant's tool registry (doc 20 section 7, Minor 1).
 *
 * ONE table, read by two tests: the registry-driven canary sweep (`integration/assistant-canary-sweep.test.ts`) calls every
 * row against a canary-seeded tenant, and the arch test (`arch/assistantToolFixtures.test.ts`) fails the build when a tool in
 * `tools/registry.ts` has no row here (or a row names a tool that no longer exists). So a tool the scripted conversation never
 * happens to call is still canaried, and a NEW tool cannot ship without saying how it is exercised.
 *
 * A row is `{ cls, args }`: `cls` names the INPUT CLASS (what kind of input this is, from a closed list, so the table reads as
 * a coverage matrix) and `args` builds the raw argument JSON from the seeded ids. A string is sent as-is (malformed JSON).
 * Pure: no database, no import of the code under test beyond the tool-name type, so the arch test can load it anywhere.
 */
import type { ToolName } from '../../src/domain/assistant/prompt/index.ts';

/** The closed list of input classes. A row's class must be one of these (the arch test pins it). */
export const INPUT_CLASSES = [
  'typical',            // what a well-behaved model sends
  'not_found',          // a well-formed id the tenant does not have
  'foreign_tenant',     // an id that exists, in ANOTHER tenant (RLS must make it not_found)
  'invalid_shape',      // wrong type or missing field (strict zod refuses it)
  'extra_key',          // an argument the schema does not have
  'malformed_json',     // not JSON at all
  'contact_in_arg',     // the model writes an address or phone into text it authors
  'placeholder_tamper', // the model drops or invents a ⟦…⟧ placeholder when it rewrites owner text
  'stale_version',      // based_on_version is behind the row
  'boundary',           // empty, reserved, over-long, duplicate, rate-limited
] as const;
export type InputClass = (typeof INPUT_CLASSES)[number];

/** Ids the sweep seeds; every row's `args` reads only from here. */
export type FixtureIds = {
  importId: string; foreignImportId: string;
  draftId: string; foreignDraftId: string;
  templateId: string;            // an OWNER-saved template whose text carries contact details
  assistantTemplateId: string;   // an assistant-made, not yet owner-saved template (the only kind update_template may edit)
  sentBroadcastId: string; foreignBroadcastId: string;
  foreignTemplateId: string;
  randomId: string;
  /** Contact details the OWNER wrote into the seeded draft/template text: the tool boundary must tokenise them. */
  ownerPhone: string; ownerEmail: string;
  /** Contact-shaped values a MODEL might invent or paste into a tool argument. */
  inventedPhone: string; inventedEmail: string;
  /** The seeded IMPORT-VALUE group's name (a recipient value the assistant cannot see): creating a group with it must not reveal it exists (82 L-1). */
  importGroupName: string;
};

export type FixtureRow = { cls: InputClass; args: (ids: FixtureIds) => unknown };
const row = (cls: InputClass, args: (ids: FixtureIds) => unknown): FixtureRow => ({ cls, args });

const NO_ARGS: FixtureRow[] = [row('typical', () => ({})), row('extra_key', () => ({ x: 1 }))];
const BODY = 'שלום, מבצע השבוע בחנות. נשמח לראותכם.';
const DESIGN = (text = 'שלום {שם|לכם}, פתחנו עונה חדשה.') => ({ palette: 'teal', preheader: '', blocks: [
  { type: 'hero', kicker: '', title: 'עונה חדשה', subtitle: '' }, { type: 'text', text, align: 'start', size: 'normal' },
  { type: 'button', label: 'להזמנה', action: 'reply', url: '', replySubject: 'הזמנה', style: 'solid' }] });

/**
 * Order matters inside a tool: rows run top to bottom against one tenant, so a write that bumps `content_version`
 * (update_draft typical) comes BEFORE the stale-version row that relies on it, and a create precedes its duplicate.
 */
export const TOOL_FIXTURES: Readonly<Record<ToolName, readonly FixtureRow[]>> = {
  get_setup_state: [...NO_ARGS, row('malformed_json', () => '{')],
  get_list_summary: NO_ARGS,
  list_groups: NO_ARGS,
  list_templates: NO_ARGS,
  list_pictures: NO_ARGS,
  list_drafts: NO_ARGS,
  get_import_status: [
    row('typical', (i) => ({ import_id: i.importId })),
    row('not_found', (i) => ({ import_id: i.randomId })),
    row('foreign_tenant', (i) => ({ import_id: i.foreignImportId })),
    row('invalid_shape', () => ({ import_id: 'not-a-uuid' })),
    row('extra_key', (i) => ({ import_id: i.importId, x: 1 })),
  ],
  get_draft: [
    row('typical', (i) => ({ id: i.draftId })),
    row('not_found', (i) => ({ id: i.randomId })),
    row('foreign_tenant', (i) => ({ id: i.foreignDraftId })),
    row('invalid_shape', () => ({ id: 123 })),
  ],
  get_template: [
    row('typical', (i) => ({ id: i.templateId })),
    row('typical', (i) => ({ id: i.assistantTemplateId })),
    row('not_found', (i) => ({ id: i.randomId })),
    row('foreign_tenant', (i) => ({ id: i.foreignTemplateId })),
    row('invalid_shape', () => ({})),
  ],
  get_broadcast_report: [
    row('typical', (i) => ({ id: i.sentBroadcastId })),
    row('boundary', (i) => ({ id: i.draftId })),                 // a draft has no report: counts of nothing, never its text
    row('not_found', (i) => ({ id: i.randomId })),
    row('foreign_tenant', (i) => ({ id: i.foreignBroadcastId })),
    row('invalid_shape', () => ({ id: null })),
  ],
  create_draft: [
    row('typical', () => ({ subject: 'מבצע חדש', body: BODY, from_template_id: null })),
    row('contact_in_arg', (i) => ({ subject: 'צרו קשר', body: `התקשרו ${i.inventedPhone} או כתבו ${i.inventedEmail}`, from_template_id: null })),
    row('contact_in_arg', (i) => ({ subject: `${i.inventedEmail} מבצע`, body: BODY, from_template_id: null })),
    row('placeholder_tamper', () => ({ subject: 'מבצע', body: 'שלום ⟦טלפון 1⟧', from_template_id: null })),
    row('boundary', () => ({ subject: '   ', body: BODY, from_template_id: null })),
    row('boundary', () => ({ subject: 'מבצע', body: '   ', from_template_id: null })),
    row('foreign_tenant', (i) => ({ subject: 'מבצע', body: BODY, from_template_id: i.foreignTemplateId })),
    row('invalid_shape', () => ({ subject: 'מבצע' })),
    row('extra_key', () => ({ subject: 'מבצע', body: BODY, from_template_id: null, status: 'scheduled' })),
  ],
  update_draft: [
    // The seeded draft's phone and address are shown to the model as ⟦טלפון 1⟧ / ⟦כתובת 1⟧; the model must send them back as is.
    row('typical', (i) => ({ id: i.draftId, based_on_version: 1, subject: 'שלום עולם 2', body: 'התקשרו ⟦טלפון 1⟧ או כתבו ⟦כתובת 1⟧' })),
    row('stale_version', (i) => ({ id: i.draftId, based_on_version: 1, subject: 'שלום עולם 3', body: 'התקשרו ⟦טלפון 1⟧ או כתבו ⟦כתובת 1⟧' })),
    row('placeholder_tamper', (i) => ({ id: i.draftId, based_on_version: 2, subject: 'שלום', body: 'התקשרו ⟦טלפון 1⟧' })),
    row('placeholder_tamper', (i) => ({ id: i.draftId, based_on_version: 2, subject: 'שלום', body: 'התקשרו ⟦טלפון 1⟧ ⟦כתובת 1⟧ ⟦טלפון 2⟧' })),
    row('contact_in_arg', (i) => ({ id: i.draftId, based_on_version: 2, subject: 'שלום', body: `התקשרו ${i.inventedPhone} ⟦טלפון 1⟧ ⟦כתובת 1⟧` })),
    row('not_found', (i) => ({ id: i.randomId, based_on_version: 1, subject: 'a', body: 'b' })),
    row('foreign_tenant', (i) => ({ id: i.foreignDraftId, based_on_version: 1, subject: 'a', body: 'b' })),
    row('invalid_shape', (i) => ({ id: i.draftId, based_on_version: 'one', subject: 'a', body: 'b' })),
  ],
  design_draft: [
    row('typical', () => ({ id: null, based_on_version: null, subject: 'מבצע מעוצב', design: DESIGN() })),
    // The plain draft update_draft left at version 2: its two contacts come back as placeholders, inside blocks.
    row('stale_version', (i) => ({ id: i.draftId, based_on_version: 1, subject: 'שלום', design: DESIGN('התקשרו ⟦טלפון 1⟧ או כתבו ⟦כתובת 1⟧') })),
    row('placeholder_tamper', (i) => ({ id: i.draftId, based_on_version: 2, subject: 'שלום', design: DESIGN('התקשרו ⟦טלפון 1⟧') })),
    row('typical', (i) => ({ id: i.draftId, based_on_version: 2, subject: 'שלום', design: DESIGN('התקשרו ⟦טלפון 1⟧ או כתבו ⟦כתובת 1⟧') })),
    row('contact_in_arg', (i) => ({ id: null, based_on_version: null, subject: 'מבצע', design: DESIGN(`התקשרו ${i.inventedPhone}`) })),
    row('contact_in_arg', (i) => ({ id: null, based_on_version: null, subject: 'מבצע', design: { ...DESIGN(), preheader: i.inventedEmail } })),
    row('placeholder_tamper', (i) => ({ id: null, based_on_version: null, subject: 'מבצע', design: { ...DESIGN(), blocks: [{ type: 'file', file_id: i.randomId }] } })),
    row('boundary', () => ({ id: null, based_on_version: null, subject: 'מבצע', design: { ...DESIGN(), blocks: [{ type: 'divider' }] } })),
    row('boundary', () => ({ id: null, based_on_version: null, subject: 'מבצע', design: DESIGN('') })),
    row('not_found', (i) => ({ id: i.randomId, based_on_version: 1, subject: 'a', design: DESIGN() })),
    row('foreign_tenant', (i) => ({ id: i.foreignDraftId, based_on_version: 1, subject: 'a', design: DESIGN() })),
    row('invalid_shape', () => ({ id: null, based_on_version: null, subject: 'a', design: { palette: 'navy', preheader: '', blocks: [{ type: 'html', html: '<b>x</b>' }] } })),
    row('extra_key', () => ({ id: null, based_on_version: null, subject: 'a', design: { palette: 'navy', preheader: '', blocks: [{ type: 'divider', showTo: null }] } })),
  ],
  save_template: [
    row('typical', () => ({ name: 'תבנית מבצע', subject: 'מבצע', body: BODY, derived_from_template_id: null })),
    row('boundary', () => ({ name: 'תבנית מבצע', subject: 'מבצע', body: BODY, derived_from_template_id: null })),   // the same name again: a duplicate
    row('contact_in_arg', (i) => ({ name: `תבנית ${i.inventedPhone}`, subject: 'מבצע', body: BODY, derived_from_template_id: null })),
    row('contact_in_arg', (i) => ({ name: 'עם כתובת', subject: 'מבצע', body: `כתבו ${i.inventedEmail}`, derived_from_template_id: null })),
    row('boundary', () => ({ name: '', subject: 'מבצע', body: BODY, derived_from_template_id: null })),
    row('boundary', () => ({ name: 'ארוך'.repeat(40), subject: 'מבצע', body: BODY, derived_from_template_id: null })),
    row('foreign_tenant', (i) => ({ name: 'נגזרת', subject: 'מבצע', body: BODY, derived_from_template_id: i.foreignTemplateId })),
    row('invalid_shape', () => ({ name: 'x' })),
  ],
  update_template: [
    // The assistant template's name carries the owner's address: shown as ⟦כתובת 1⟧, restored on write.
    row('typical', (i) => ({ id: i.assistantTemplateId, based_on_version: 1, name: 'טיוטה ⟦כתובת 1⟧', subject: 'מבצע חדש', body: BODY })),
    row('stale_version', (i) => ({ id: i.assistantTemplateId, based_on_version: 1, name: 'טיוטה ⟦כתובת 1⟧', subject: 'מבצע', body: BODY })),
    row('placeholder_tamper', (i) => ({ id: i.assistantTemplateId, based_on_version: 2, name: 'טיוטה', subject: 'מבצע', body: BODY })),
    row('contact_in_arg', (i) => ({ id: i.assistantTemplateId, based_on_version: 2, name: 'טיוטה ⟦כתובת 1⟧', subject: 'מבצע', body: `חייגו ${i.inventedPhone}` })),
    row('boundary', (i) => ({ id: i.templateId, based_on_version: 1, name: 'x', subject: 'a', body: 'b' })),      // an owner-saved template is not the assistant's to edit
    row('not_found', (i) => ({ id: i.randomId, based_on_version: 1, name: 'x', subject: 'a', body: 'b' })),
    row('foreign_tenant', (i) => ({ id: i.foreignTemplateId, based_on_version: 1, name: 'x', subject: 'a', body: 'b' })),
    row('invalid_shape', (i) => ({ id: i.assistantTemplateId })),
  ],
  create_group: [
    row('typical', () => ({ name: 'לקוחות חדשים' })),
    row('boundary', () => ({ name: 'לקוחות חדשים' })),             // duplicate
    row('boundary', () => ({ name: 'כולם' })),                      // reserved
    row('boundary', () => ({ name: '   ' })),
    row('boundary', () => ({ name: 'ארוך'.repeat(20) })),
    row('contact_in_arg', (i) => ({ name: `קבוצה ${i.inventedPhone}` })),
    row('contact_in_arg', (i) => ({ name: i.inventedEmail })),
    row('boundary', () => ({ name: 'קבוצה גבולית' })),   // (a guess at the hidden group's name is no longer a fixture row: since 0347 it creates a normal visible group under the model's own text, covered by RT91-04 and review 82 L-1)
    row('extra_key', () => ({ name: 'ב', status: 'scheduled' })),
    row('invalid_shape', () => ({ name: 5 })),
  ],
  show_card: [
    row('typical', (i) => ({ kind: 'composer', id: i.draftId })),
    row('typical', (i) => ({ kind: 'import_review', id: i.importId })),
    row('typical', () => ({ kind: 'group_assign', id: null })),
    row('typical', () => ({ kind: 'manual_setup', id: null })),
    row('typical', () => ({ kind: 'handoff_settings', id: null })),
    row('not_found', (i) => ({ kind: 'composer', id: i.randomId })),
    row('foreign_tenant', (i) => ({ kind: 'import_review', id: i.foreignImportId })),
    row('boundary', () => ({ kind: 'composer', id: null })),        // a card that needs an id, without one
    row('invalid_shape', () => ({ kind: 'send_everything', id: null })),
  ],
  send_test_to_owner: [
    row('typical', () => ({ source: 'neutral', id: null })),
    row('typical', (i) => ({ source: 'draft', id: i.draftId })),
    row('typical', (i) => ({ source: 'template', id: i.templateId })),
    row('boundary', (i) => ({ source: 'neutral', id: i.draftId })), // a neutral test with an id
    row('not_found', (i) => ({ source: 'draft', id: i.randomId })),
    row('foreign_tenant', (i) => ({ source: 'draft', id: i.foreignDraftId })),
    row('boundary', () => ({ source: 'neutral', id: null })),       // the queue fills to the hourly cap of 5 ...
    row('boundary', () => ({ source: 'neutral', id: null })),
    row('boundary', () => ({ source: 'neutral', id: null })),       // ... and this one is refused (rate_limited)
    row('invalid_shape', () => ({ source: 'everyone', id: null })),
  ],
};
