/**
 * apps/api/src/http/v1/errors.ts — every refusal the public API can answer, in one table.
 *
 * The CODE is the contract: a program branches on it, it never changes meaning, and `test/unit/api-v1-contract.test.ts` holds
 * the OpenAPI file and the help page to this list. The message is for the developer reading a log, in English on purpose; the
 * owner's screens word a code themselves.
 */
export const V1_ERRORS = {
  key_missing: [401, 'Send the key as "Authorization: Bearer swk_...".'],
  key_invalid: [401, 'This key is not known.'],
  key_revoked: [401, 'This key was revoked.'],
  key_expired: [401, 'This key has expired.'],
  account_inactive: [403, 'The account is not active, or the person who made this key is no longer its owner.'],
  scope_missing: [403, 'This key does not have the permission this request needs.'],
  rate_limited: [429, 'Too many requests. Wait for Retry-After seconds.'],
  invalid_json: [400, 'The body must be a JSON object.'],
  unknown_property: [400, 'The body has a property this request does not take.'],
  invalid_parameter: [400, 'A parameter is missing or cannot be read.'],
  invalid_cursor: [400, 'This cursor cannot be read. Start again without one.'],
  not_found: [404, 'There is no such thing in this account.'],
  idempotency_key_invalid: [400, 'Idempotency-Key must be 1 to 100 visible ASCII characters.'],
  idempotency_mismatch: [409, 'This Idempotency-Key was already used for a different request.'],
  consent_required: [400, 'Say where this person\'s address came from: consent.attest must be true, with a basis.'],
  consent_note_required: [400, 'The basis "other" needs a note.'],
  invalid_email: [400, 'This is not an email address we can write to.'],
  not_invitable: [409, 'This address cannot be invited.'],
  invites_paused: [409, 'Invitations by API are paused, because of how the last ones were received. The owner was told, and can switch them on again.'],
  invite_limit: [429, 'The account has sent the confirmation mails it can send today. The number grows as people confirm.'],
  left_the_list: [409, 'This person left the list or their address stopped working. Only they can come back.'],
  account_not_ready: [409, 'The account cannot invite people yet.'],
  trial_review_pending: [409, 'The trial account is waiting for approval.'],
  plan_limit: [409, 'The plan has no room for more people.'],
  field_not_found: [400, 'There is no such field.'],
  field_value_invalid: [400, 'The value does not fit the kind of the field.'],
  name_invalid: [400, 'The name is missing, too long, or uses characters or words that are not allowed.'],
  name_taken: [409, 'There is already a group with this name.'],
  group_limit: [409, 'The account has the most groups it can have.'],
  group_not_editable: [409, 'People cannot be put into this group by hand: it is archived, not saved yet, or filled by a rule.'],
  unknown_subscribers: [400, 'One of the ids is not a subscriber of this account.'],
  subject_required: [400, 'A mailing needs a subject.'],
  content_required: [400, 'A mailing needs text.'],
  content_too_long: [400, 'The subject or the text is too long.'],
  server_error: [500, 'Something went wrong on our side. Try again.'],
} as const satisfies Record<string, readonly [number, string]>;

export type V1ErrorCode = keyof typeof V1_ERRORS;

/** What the domain calls a refusal, and what this API calls it. A code missing here is a bug, and answers `server_error`. */
export const FROM_DOMAIN: Readonly<Record<string, V1ErrorCode>> = {
  not_found: 'not_found', attestation_required: 'consent_required', invalid_consent_basis: 'consent_required', invalid_consent_note: 'consent_required',
  consent_note_required: 'consent_note_required', invalid_email: 'invalid_email', rate_limited: 'rate_limited',
  field_not_found: 'field_not_found', field_value_invalid: 'field_value_invalid', name_invalid: 'name_invalid', name_too_long: 'name_invalid',
  name_required: 'name_invalid', reserved_group_name: 'name_invalid',
  filter_invalid: 'invalid_parameter', rule_invalid: 'invalid_parameter', rule_group_not_found: 'not_found',
  invalid_ids: 'invalid_parameter', nothing_to_change: 'invalid_parameter', too_many_ids: 'invalid_parameter', add_remove_overlap: 'invalid_parameter',
  unknown_subscribers: 'unknown_subscribers', group_limit: 'group_limit', group_name_taken: 'name_taken',
  group_archived: 'group_not_editable', group_not_saved: 'group_not_editable', group_is_smart: 'group_not_editable',
  audience_invalid: 'invalid_parameter', audience_group_not_found: 'not_found', audience_group_unusable: 'group_not_editable',
};
