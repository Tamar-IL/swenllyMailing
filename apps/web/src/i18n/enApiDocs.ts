/** English twin of `heApiDocs.ts`. Code, property names and event names are the same in every language. */
export const page = {
  title: 'Developer guide',
  lead: 'This page is for whoever connects another system to your account. You can pass it to them as it is.',
  toc: 'On this page', copy: 'Copy', copied: 'Copied.', download: 'Download the full description (OpenAPI)',
  sections: {
    start: 'Getting started', limits: 'What a key cannot do', routes: 'Actions', add: 'Inviting a person to the list', mailing: 'Preparing a draft',
    paging: 'Pages', repeat: 'Repeating a request without doing it twice', rate: 'Limits', hooks: 'Webhooks', errors: 'Errors',
  },
  base: 'Base address', example: 'Example', answer: 'Response',
} as const;

export const start = [
  'The account owner creates a key on the “API keys” screen. Send the key with every request, in the `Authorization` header.',
  'Requests and responses are `JSON`. Times are in `UTC`. A property the request does not know is refused, and its name appears in the response.',
  'Keep the key on your server. The API cannot be called from a page in a browser.',
] as const;

export const cannot = {
  intro: 'The key prepares and the account owner approves. These are not missing permissions: actions like these simply don’t exist in the API.',
  items: ['Send or schedule a campaign.', 'Switch on an automation.', 'Add a person as already confirmed. Everyone gets an email and confirms themselves.', 'Bring back someone who was removed or whose address is blocked.', 'Get open or click data. We don’t measure them.'],
} as const;

export const columns = { route: 'Action', does: 'What it does', scope: 'Permission', code: 'Code', status: 'Status', means: 'Meaning', event: 'Event name', when: 'When' } as const;

export const routes: Record<string, string> = {
  'GET /account': 'Which account the key belongs to and what it may do', 'GET /subscribers': 'Subscribers, newest first. Filter by `status`, `group_id` and `search`',
  'POST /subscribers': 'Invite a person to the list', 'GET /subscribers/{id}': 'One person’s details', 'PATCH /subscribers/{id}': 'Change name or fields. What is not sent stays as it is',
  'POST /subscribers/{id}/unsubscribe': 'Remove from the list. Only the person can come back', 'GET /groups': 'List of groups', 'POST /groups': 'New group',
  'POST /groups/{id}/people': 'Add or remove people from a group', 'GET /fields': 'Fields the account owner defined', 'GET /mailings': 'Campaigns and their results. state is `sent`, `draft`, `outbox` or `archived`',
  'POST /mailings': 'Prepare a campaign as a draft', 'GET /mailings/{id}': 'One campaign and its results',
};

export const add = {
  body: [
    '`consent` says where the address came from, and is kept as a record. `basis` is `paper_form`, `existing_customers`, `event_signup`, or `other` with an explanation in `note`.',
    'The person gets one email and joins only if they confirm. Until then their status is `pending`. When they confirm, you receive `subscriber.joined`.',
    'Already on the list: the response is `already_on_list`, nothing is sent and their details don’t change. Removed: the response is `left_the_list`.',
    'If the account owner switched on an automation for a group, people you add to it will receive its emails.',
  ],
} as const;
export const mailing = { body: ['A campaign is always saved as a draft, and the account owner reviews and sends it. The advertising mark is added to the subject, and the sender details and a way to unsubscribe are part of every campaign.'] } as const;
export const paging = { body: 'A long list arrives in parts. Send `next_cursor` as `cursor` to get the next part, until it is `null`. `limit` is 1 to 100.' } as const;
export const repeat = { body: 'If a response was lost, send the same request again with the same `Idempotency-Key` header. It runs once, and you get the first response. The value is kept for 24 hours.' } as const;
export const rate = {
  items: ['120 requests a minute per key.', '200 invitations an hour for the whole account.', '100 confirmation emails a day at first, shared with sign-up forms. The number grows as people confirm, up to 2,000.', 'The number of subscribers in your plan.'],
  after: 'Past a limit you get a `429` response, and the `Retry-After` header says how many seconds to wait.',
} as const;
export const webhooks = {
  body: [
    'The account owner adds an address and chooses what to report. We send it a `POST` with `JSON`.',
    'Answer with a `2xx` response within 8 seconds. Otherwise we retry up to 8 times over about 22 hours. After 8 failures in a row the address is paused, and what happens while paused is not kept: after turning it on again, read the list through the API.',
    'After a large change, such as removing thousands of people at once, updates arrive one after another, up to about 600 a minute. `occurred_at` says when each thing happened.',
    'The same update can arrive twice, and not always in order. The `id` is the same on every attempt, so you can ignore duplicates.',
  ],
  signature: 'Checking the signature',
  signatureBody: 'Compute `HMAC-SHA256` over the time, a dot and the body as received, with the address’s secret. For a day after creating a new secret the header holds two signatures, and it is enough that one matches.',
  events: {
    'subscriber.joined': 'A person confirmed and joined', 'subscriber.unsubscribed': 'A person was removed from the list', 'subscriber.bounced': 'An address stopped working',
    'subscriber.complained': 'A person marked a campaign as spam. Arrives once per person, along with an update that they were removed', 'mailing.finished': 'A campaign finished sending',
  } as Record<string, string>,
} as const;

export const errorsIntro = 'Every error is `JSON` with `error` and `message`. Your software should decide by `error`; its meaning will not change.';
export const errors: Record<string, string> = {
  key_missing: 'No key was sent', key_invalid: 'The key is not recognised', key_revoked: 'The key was revoked', key_expired: 'The key has expired', account_inactive: 'The account is not active, or the key’s creator is no longer an owner',
  scope_missing: 'The key lacks the needed permission', rate_limited: 'Too many requests. Wait as `Retry-After` says', invalid_json: 'The body is not valid JSON', unknown_property: 'An unknown property was sent',
  invalid_parameter: 'A parameter is missing or invalid', invalid_cursor: 'The `cursor` is invalid. Start without it', not_found: 'There is nothing like that in the account', idempotency_key_invalid: 'The `Idempotency-Key` is invalid',
  idempotency_mismatch: 'This `Idempotency-Key` was already used for a different request', consent_required: '`consent` is missing or invalid', consent_note_required: '`basis` is `other` and the explanation is missing', invalid_email: 'The address is not valid',
  not_invitable: 'This address cannot be invited', invites_paused: 'Invitations through the API were stopped because of how earlier ones were received. The account owner can turn them on again', invite_limit: 'All of today’s confirmation emails have been sent. The number grows as people confirm', left_the_list: 'The person was removed or the address stopped working. Only they can come back', account_not_ready: 'The account cannot invite people yet',
  trial_review_pending: 'The trial account is waiting for approval', plan_limit: 'The plan has no room for more people', field_not_found: 'There is no such field', field_value_invalid: 'The value does not suit the field’s type',
  name_invalid: 'The name is missing, too long or not allowed', name_taken: 'A group with this name already exists', group_limit: 'You’ve reached the maximum number of groups', group_not_editable: 'People can’t be added to this group by hand',
  unknown_subscribers: 'One of the IDs is not a subscriber in this account', subject_required: 'The subject is missing', content_required: 'The text is missing', content_too_long: 'The subject or text is too long', server_error: 'A fault on our side. Try again',
};
