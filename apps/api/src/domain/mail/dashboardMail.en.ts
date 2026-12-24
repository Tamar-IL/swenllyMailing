/**
 * The English of `dashboardMail.ts`, for an owner or team member whose saved screen language is English. Same facts, same rules
 * (no link, 72 characters a line, a name somebody typed cannot be pressed). The Hebrew there is the original and is not touched.
 */
import { formatIsraeliDateTime } from '../../lib/hebrew.ts';
import type { DashboardTemplateId, DashboardTemplateParams as P, RenderedMail } from './dashboardMail.ts';
import { oneLine, said, wrap } from './ownerMailText.ts';

/** A greeting, then paragraphs: each is wrapped to the line rule, and an empty string is a blank line. */
const mail = (subject: string, lines: string[]): RenderedMail => ({
  subject, textBody: ['Hello,', '', ...lines.flatMap((l) => (l === '' ? [''] : wrap(l))), ''].join('\n'),
});
const count = (n: number, one: string, many: string): string => (n === 1 ? `1 ${one}` : `${n.toLocaleString('en-US')} ${many}`);
const quoted = (v: string | null | undefined): string => { const s = said(v); return s ? ` "${s}"` : ''; };
const when = (at: Date): string => { const { date, time } = formatIsraeliDateTime(at); return `on ${date} at ${time} (Israel time)`; };
const STOP = 'You can turn these emails off in Settings, under "Notifications".';
const CHECK = 'it needs a look from you';

const codeMail = (subject: string, intro: string, code: string, after: string[]): RenderedMail => ({
  subject, textBody: ['Hello,', '', ...wrap(intro), '', code, '', ...after.flatMap((l) => (l === '' ? [''] : wrap(l))), ''].join('\n'),
});

const PAUSE: Record<string, string> = {
  audience_changed: 'the group’s members changed after you scheduled', audience_empty: 'the group has nobody who can be sent to',
  audience_group_unusable: 'the group was deleted or archived', audience_unchosen: 'an audience has to be chosen',
  plan_limit: 'your plan did not cover the send at that time', owner_inactive: 'the account is not active',
  picture_missing: 'a picture in the message is missing, or is not the one you approved', operator: 'our team paused the send',
  unrecorded: 'the reason for the pause was not saved',
};
const WEBHOOK: Record<string, string> = {
  timeout: 'your system did not answer in time', connection_failed: 'we could not connect to your system', dns_failed: 'the server name was not found',
  tls_failed: 'the server’s security certificate is not valid', redirect: 'your system sent us to another address', http_error: 'your system answered with an error',
  address_not_allowed: 'the address leads to an internal network', secret_unreadable: 'a new signing secret is needed',
};
const INVITES: Record<string, string> = {
  few_answers: 'almost nobody confirmed the invitation', declines: 'several people answered that they did not ask to join',
  bounces: 'many of the addresses do not exist', complaints: 'people marked the invitation as spam',
};
const FORM: Record<string, string> = {
  few_answers: 'almost nobody answered the confirmation emails', declines: 'several people answered that they did not ask to sign up',
  bounces: 'many of the typed addresses do not exist', complaints: 'people marked the confirmation email as spam',
};
const ROLE = { owner: 'Role: owner, with full access.', member: 'Role: editor. Prepares campaigns but does not send them.',
  viewer: 'Role: viewer. Figures and reports only, no subscriber details.', bookkeeper: 'Role: bookkeeper. The plan and its usage only.' } as const;
const YOU: Record<string, string> = {
  you_removed: 'You were removed from the team. You no longer have access to this business.',
  you_now_owner: 'You were made an owner, with full access.',
  you_now_editor: 'Your role is now editor: you prepare campaigns but do not send them.',
  you_now_viewer: 'You are now a viewer: figures and reports, no subscriber details.',
  you_now_bookkeeper: 'Your role is now bookkeeper: the plan and its usage only.',
  you_areas_changed: 'The areas you can work in have changed. Your menu shows them.',
};
const TEAM: Record<string, string> = {
  joined: 'A team member was added:', removed: 'A team member was removed:', now_owner: 'A team member was made an owner:', now_editor: 'A team member was made an editor:',
  now_viewer: 'A team member was made a viewer:', now_bookkeeper: 'A team member was made a bookkeeper:', areas_changed: 'The areas an editor can work in were changed:',
};

export const ENGLISH_TEMPLATES: Record<DashboardTemplateId, (p: P) => RenderedMail> = {
  password_reset_code: (p) => codeMail(`Your password reset code: ${p.code}`, 'Your code for resetting your Swenlly password:', p.code, [
    'The code works for 10 minutes. If you did not ask to reset your password, ignore this email and nothing will change.', '',
    `The request came in at ${formatIsraeliDateTime(p.at).time} (Israel time).`,
  ]),
  reply_to_verification_code: (p) => codeMail(`Your code for the reply address: ${p.code}`,
    `We were asked to send the replies of ${said(p.tenantName, 20) ? `${said(p.tenantName, 20)}’s` : 'your'} readers to this address. To agree, type this code on the Settings screen:`, p.code, [
      'The code works for 10 minutes. If you did not ask for this change, ignore this email: without the code nothing changes.',
    ]),
  broadcast_paused_notice: (p) => {
    const reason = `The reason: ${PAUSE[p.reason ?? ''] ?? CHECK}.`;
    const name = said(p.broadcastSubject, 40);
    if (p.automation) {
      return mail('An automation was stopped', [name ? `The automation "${name}" was stopped.` : 'One of your automations was stopped.', reason, '',
        'Until you turn it on again, nobody gets messages from it.', 'To continue, sign in to the dashboard and open "Automations".']);
    }
    const sent = p.sentCount ?? 0;
    return mail('Your send was paused', [name ? `The send "${name}" was paused.` : 'One of your sends was paused.', reason,
      sent > 0 ? `${count(sent, 'message was', 'messages were')} sent so far.` : 'No messages have been sent yet.', '',
      'To continue, sign in to the dashboard and check the send.']);
  },
  team_invite_code: (p) => {
    const business = said(p.tenantName, 40) || 'a business';
    return codeMail(`Invitation to the team of ${business} on Swenlly`, `You are invited to join the team of ${business} on Swenlly. ${ROLE[p.role ?? 'member']} Your code:`, p.code, [
      ...(p.site ? ['The site address, to type in a browser:', p.site, ''] : []),
      'On the sign-in screen choose "I got an invitation", and type this address and the code.',
      ...(p.until ? [`The code works once, until ${formatIsraeliDateTime(p.until).date} at ${formatIsraeliDateTime(p.until).time} (Israel time).`] : []), '',
      'Don’t know this business? You can ignore this. Without the code nothing happens.',
    ]);
  },
  team_changed_notice: (p) => {
    const you = YOU[p.reason ?? ''];
    if (you) {
      return mail(`A change to your access to ${said(p.tenantName, 40) || 'a business'}`, [`This is about the business ${said(p.tenantName, 40)} on Swenlly.`, you, '',
        `It happened ${when(p.at)}.`, 'Didn’t expect this? Reply to this email and we will check together.']);
    }
    return mail(`A change in the team of ${said(p.tenantName, 40)}`, [TEAM[p.reason ?? ''] ?? 'There was a change in the team:', said(p.who, 60),
      ...(p.reason === 'joined' && p.role ? [ROLE[p.role]] : []), '', `It happened ${when(p.at)}.`,
      'If you did not know about this, open "Team" and check who can sign in.']);
  },
  broadcast_done_notice: (p) => {
    const missed = p.count ?? 0;
    return mail('Your campaign went out', [`The campaign${quoted(p.broadcastSubject)} was sent.`, `Sent to ${count(p.sentCount ?? 0, 'recipient', 'recipients')}.`,
      ...(missed > 0 ? [`Not sent to ${count(missed, 'recipient', 'recipients')}. The report has the details.`] : []), '',
      'The full report is waiting in the dashboard, under "Campaigns".', '', STOP]);
  },
  broadcast_failed_notice: (p) => {
    const what = `The campaign${quoted(p.broadcastSubject)}`;
    const sent = p.sentCount ?? 0;
    const refused = `The mail service refused ${count(p.count ?? 0, 'message', 'messages')}.`;
    const why = 'The report under "Campaigns" shows the reason for each recipient.';
    if (p.reason === 'partly') return mail('Part of your campaign was not sent', [`${what} was sent to ${count(sent, 'recipient', 'recipients')}.`, refused, '', why]);
    return mail('Your campaign did not get there', p.reason === 'stuck'
      ? [`${what} stopped before the end, because of a fault in the mail service.`, sent > 0 ? `So far it was sent to ${count(sent, 'recipient', 'recipients')}.` : 'No messages have been sent yet.', '',
        'Reply to this email and we will help finish the send.']
      : p.reason === 'refused' ? [`${what} did not reach anyone.`, refused, '', why]
        : [`${what} was not sent to anyone.`, 'When its time came, the list had no recipient who could be sent to.', '', 'The report under "Campaigns" has the details.']);
  },
  new_subscribers_notice: (p) => {
    const n = p.count ?? 0;
    return mail(n === 1 ? 'A new subscriber joined your list' : `${n.toLocaleString('en-US')} new subscribers joined your list`, [
      `In the last hour ${count(n, 'subscriber', 'subscribers')} joined your list.`, '', 'You can see who under "Subscribers" in the dashboard.', '', STOP]);
  },
  import_done_notice: (p) => mail('Your contact import has finished', ['The import you started has finished.',
    `${count(p.count ?? 0, 'contact', 'contacts')} will get an email asking them to confirm.`,
    'The emails go out gradually. Campaigns reach only those who confirmed.', '', 'You can follow it under "Subscribers", in "Import".', '', STOP]),
  account_approved_notice: (p) => {
    const n = p.peopleCount ?? 0;
    const again = p.count ?? 0;
    return mail(again > 0 ? 'Your account is approved, and your list is waiting for you' : n > 0 ? 'Your account is approved, and the invitations are going out' : 'Your account is approved', [
      p.reason === 'plan' ? 'Your plan is active. You can invite and send.' : 'We checked your account and approved it. You can now invite and send.',
      ...(n > 0 ? ['', `The import you approved started by itself: ${count(n, 'person', 'people')} will get an invitation email.`, 'You do not need to do anything. Campaigns go only to people who confirm.'] : []),
      ...(again > 0 ? ['', 'The list you saved changed while it waited, so we sent nothing from it. Open "Subscribers", check the list and approve it again.'] : []),
      ...(n === 0 && again === 0 ? ['', 'Sign in to the dashboard to go on.'] : [])]);
  },
  draft_ready_notice: (p) => mail('A campaign is ready and waiting for your approval', [
    `${said(p.who, 40) || 'An editor in your team'} prepared a campaign and marked it as ready.`, `The subject: ${said(p.broadcastSubject, 60)}`, '',
    'Sign in to the dashboard, go to "Campaigns" and open the draft. There you can check and send it, or give it back with a note.', '',
    'Nothing is sent without your approval.']),
  draft_returned_notice: (p) => {
    const note = said(p.note, 500);
    return mail('A campaign you prepared came back to you', [
      `${said(p.who, 40) || 'The owner'} checked the campaign and gave it back to you.`, `The subject: ${said(p.broadcastSubject, 60)}`, '',
      ...(note === '' ? [] : ['The note:', note, '']), 'Fix the draft under "Campaigns", then mark it as ready again.']);
  },
  trouble_notice: (p) => {
    const n = (p.count ?? 0).toLocaleString('en-US');
    if (p.reason === 'stopped_bounces' || p.reason === 'stopped_complaints') {
      const what = p.automation ? 'automatic emails (confirmations and invitations)' : 'campaigns';
      const happened = p.reason === 'stopped_complaints'
        ? (p.count === 1 ? 'One person marked a message of yours as spam.' : `${n} people marked messages of yours as spam.`)
        : p.count === 1 ? `One email from your ${what} came back from an address that does not exist.` : `${n} emails from your ${what} came back from addresses that do not exist.`;
      return mail('We stopped your sending', [
        happened, `This was measured over ${(p.sentCount ?? 0).toLocaleString('en-US')} emails from the last day. Mail providers are very strict, so we stop early.`, '',
        'What now: campaigns and automations are stopped. Join confirmations, welcomes and requests to leave go on as usual. What was already sent is not affected, and what is waiting is not lost.', '',
        'Who resumes: the Swenlly team. We were alerted to the stop. Reply to this email and tell us where the addresses came from, and after checking we will resume sending.']);
    }
    const complaints = p.reason === 'complaints';
    return mail(complaints ? 'Some recipients marked you as spam' : 'Many messages came back undelivered', [
      complaints ? `Recipients who marked your messages as spam in the last day: ${n}.` : `Messages that came back from addresses that do not exist in the last day: ${n}.`,
      complaints ? 'We removed them from your list, and they will get no more messages.' : 'We stopped sending to those addresses.', '',
      'Check where the addresses came from. If this goes on, we will have to stop sending so that your messages keep arriving.', '', STOP]);
  },
  webhook_paused_notice: (p) => ({
    subject: 'We stopped sending updates to your system',
    textBody: ['Hello,', '', ...wrap('We tried again and again to send updates to the system you connected, and could not:'), (p.webhookHost ?? '').slice(0, 70), '',
      ...wrap(`The reason: ${WEBHOOK[p.reason ?? ''] ?? 'the send failed'}.`), '',
      ...wrap('We stopped trying. Your campaigns and subscribers are not affected. When your system works again, open the connections page in the dashboard, send a test and turn it on again.'), ''].join('\n'),
  }),
  api_invites_notice: (p) => (p.reason === 'near_limit'
    ? mail('Invitations from your connected system: today’s limit is near', [
      'The system you connected and your sign-up forms have today sent almost all the confirmation emails one day allows. Once the limit is used up, further invitations are refused until tomorrow.', '',
      'The limit grows by itself as more people confirm that they want to join. If you did not expect this many invitations, check which keys are active on the connections page in the dashboard.'])
    : mail('We stopped the invitations from your connected system', [
      'For now the system you connected cannot invite people to your list.', `The reason: ${INVITES[p.reason ?? ''] ?? CHECK}.`, '',
      'This usually means that people were invited who did not ask to hear from you. Those who already joined stay on the list, and your campaigns go on as usual.', '',
      'Check where the addresses came from, then open the connections page in the dashboard and turn invitations on again.'])),
  automation_notice: (p) => {
    const n = p.peopleCount ?? 0;
    const people = p.people ?? [];
    const note = oneLine(p.note ?? '', 200);
    return {
      subject: n === 1 ? '1 person reached a step in your automation' : `${n} people reached a step in your automation`,
      textBody: ['Hello,', '', ...wrap(`The automation "${said(p.automationName, 40)}" asked to let you know.`),
        ...(note === '' ? [] : ['', ...wrap(note)]), '', 'Who got there:', ...people.map((x) => oneLine(x, 70)),
        ...(n > people.length ? [`And ${n - people.length} more.`] : []), ''].join('\n'),
    };
  },
  form_paused_notice: (p) => mail('Your sign-up form was paused', [
    `For now we closed the form "${oneLine(p.formName ?? '', 40)}".`, `The reason: ${FORM[p.reason ?? ''] ?? CHECK}.`, '',
    'This usually means that someone typed other people’s addresses into the form. Those who already joined stay on the list, and anyone who wants to join can still do so by email.', '',
    'To open the form again, sign in to the dashboard, go to Subscribers and then Forms. First check where the link is published.']),
};
