/** English twin of `heHelp.ts`: the same topics in the same order, with the labels the English screens use. */
import type { HelpTopic } from './heHelp.ts';
export type { HelpTopic } from './heHelp.ts';

export const page = {
  title: 'Help',
  intro: 'Short answers, screen by screen.',
  search: 'Search help', searchHelp: 'For example: unsubscribe, file, Shabbat',
  topics: 'Topics',
  open: (title: string) => `Go to ${title}`,
  none: 'No answer matches those words. Try a single word, or browse the topics.',
  found: (n: number) => (n === 1 ? '1 answer found' : `${n} answers found`),
  clear: 'Show all answers',
} as const;

export const topics: HelpTopic[] = [
  { id: 'home', title: 'Home', to: '/', needs: 'home', items: [
    { q: 'What are the numbers at the top?', a: 'How many active subscribers you have, how many are waiting to confirm, and what was sent in the last 30 days. Clicking a number opens the list behind it.' },
    { q: 'Where do I see what’s waiting for me?', a: 'At the top of Home, and on the bell at the top of every screen. The number on the bell is how many things are new since you last opened it.' },
  ] },
  { id: 'subscribers', title: 'Subscribers', to: '/subscribers', needs: 'people', items: [
    { q: 'How does someone join my list?', a: 'They send an email, even an empty one, to your sign-up address and get a confirmation request. Only after they reply “כן” (yes) are they an active subscriber who gets campaigns.' },
    { q: 'Why do people I imported show as “Unconfirmed”?', a: 'Each person confirms for themselves that they want your emails. Those who reply “כן” (yes) join, and those who don’t reply get nothing.' },
    { q: 'Someone unsubscribed. Can I add them back?', a: 'Only they can. If they email your sign-up address again and confirm, they return to the list.' },
    { q: 'What does “Bounced” mean?', a: 'Mail to this address came back. We stopped sending to it, so your campaigns keep reaching everyone else.' },
    { q: 'What is a smart group?', a: 'A group that fills itself by conditions you set, for example people who joined this month, or people from your town who asked for a file. Before every send you see how many people are in it.' },
    { q: 'How do I know who has stopped reading?', a: 'There is no way to know who opens an email. The “List cleanup” tab shows who hasn’t asked for a file or written to our address for a long time. That is a sign, not proof.' },
  ] },
  { id: 'broadcasts', title: 'Campaigns', to: '/broadcasts', needs: 'campaigns', items: [
    { q: 'Why doesn’t my campaign go out on Shabbat?', a: 'On Shabbat and holidays sending waits, then carries on. Times follow Jerusalem.' },
    { q: 'What does the filter check look for?', a: 'Things that make an email get blocked or arrive empty for readers with filtered internet. Something that would be blocked must be fixed before sending. A warning can be approved and sent.' },
    { q: 'I changed my business details. What happens to a campaign I already approved?', a: 'When you save, we show which approved emails are affected, and you choose whether they go out with the previous details or the new ones.' },
    { q: 'Why can’t I delete the unsubscribe line?', a: 'The law requires a way to unsubscribe in every campaign. You can add a sentence before it, in Settings.' },
  ] },
  { id: 'automations', title: 'Automations', to: '/automations', needs: 'automations', items: [
    { q: 'Who gets the emails?', a: 'Only people it happens to after you turn it on. The exception is a start that follows a date: it also covers people already on the list, and the screen says so before you turn it on.' },
    { q: 'How do I change an email in a running automation?', a: 'Pause it, make the change and turn it on again. An email more than seven days late isn’t sent.' },
    { q: 'How do I edit the path?', a: 'On the map, click a step to edit it, or a plus to add one in that place. If you prefer, switch to the list: it is exactly the same path.' },
  ] },
  { id: 'reports', title: 'Reports', to: '/reports', needs: 'reports', items: [
    { q: 'Why are there no open rates?', a: 'We don’t track who opened or clicked. For filtered readers the number wouldn’t be true either.' },
    { q: 'How do I find out why people unsubscribed?', a: 'In Settings you can turn on a short question in the email that confirms the removal. Answers are counted in reports, without names.' },
  ] },
  { id: 'files', title: 'Files', to: '/files', needs: 'files', items: [
    { q: 'How does a file reach someone with email only?', a: 'They send an empty email to the request address in your campaign and get the file by email. A large file arrives as a private Google Drive share, and no Google account is needed.' },
    { q: 'Can someone else ask for a file in a subscriber’s name?', a: 'The file is sent only to the address the request came from.' },
  ] },
  { id: 'pictures', title: 'Pictures', to: '/pictures', needs: 'pictures', items: [
    { q: 'Why do I need to describe each picture?', a: 'Some readers have pictures blocked, and the description appears instead.' },
  ] },
  { id: 'inbound', title: 'Inbound log', to: '/inbound', needs: 'owner', items: [
    { q: 'Why was an email blocked?', a: 'We couldn’t verify that it really came from the address written on it. We added nobody to the list and sent no file. You can read it there.' },
  ] },
  { id: 'team', title: 'Team', to: '/settings/team', needs: 'owner', items: [
    { q: 'What can an editor do?', a: 'Prepare campaigns, templates, automations, files and pictures. They can’t send, approve, download lists, or change subscribers or settings.' },
    { q: 'How do I let someone see only reports, or only the plan?', a: 'In settings, under “Team”. A viewer sees figures and reports without subscribers’ details, and a bookkeeper sees only the plan and usage. For an editor you can choose what they work on.' },
    { q: 'How do I remove someone?', a: 'In Settings, under “Team”. They are signed out of every device at once, and what they prepared stays with you.' },
  ] },
  { id: 'account', title: 'Your account', to: '/', items: [
    { q: 'How do I switch between businesses?', a: 'Click the business name at the top of the screen and choose another. To join another business, click “I have an invite code” there.' },
    { q: 'I forgot my password.', a: 'Sign out, and on the sign-in screen click “Forgot your password?”. You’ll get an email with a code, with no link.' },
  ] },
  { id: 'settings', title: 'Settings', to: '/settings', needs: 'owner', items: [
    { q: 'Where do readers’ replies go?', a: 'To the reply-to address in Settings, under “Sending”. Changing it needs a code sent to the new address.' },
    { q: 'Which emails can’t I turn off?', a: 'A campaign that stopped or didn’t go out, sign-in codes and team changes. You choose the rest under “Email notifications”.' },
  ] },
];
