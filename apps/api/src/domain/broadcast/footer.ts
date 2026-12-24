/**
 * apps/api/src/domain/broadcast/footer.ts — AC-B3 and AC-B6, the outbound half of unsubscribe.
 *
 * The inbound half already exists (`domain/subscribe/unsubscribe.ts`). This is the other end of
 * it: the per-recipient footer of UX §4.8 and the RFC 8058 headers of decision **F1**.
 *
 * F1 is the reason this file is shaped the way it is. A broadcast's `Reply-To` is the OWNER's
 * mailbox (the locked sending model), so a "הסר" reply lands somewhere we do not read. The
 * footer therefore leads with an address the system DOES read, printed as plain text, and treats
 * the reply as a supported second path rather than pretending nobody will use it:
 *
 *   1. **The token is per-recipient** (`subscribers.unsubscribe_token`), so an unsubscribe needs
 *      no matching and cannot be ambiguous. It is single-purpose — the address grammar gives it
 *      no other meaning — and it works on an EMPTY body.
 *   2. **"שלחו מייל ריק"** is the same mechanic as the invitation block and Button B: one verb
 *      the recipient learns once.
 *   3. **The reply path is printed anyway, and honestly.**
 *   4. **`List-Unsubscribe` + `List-Unsubscribe-Post`.** Invisible to filtered recipients, and
 *      material to reputation with Gmail, which is where most of this audience is.
 *   5. **The consent date is inside every message** — an anti-complaint device: a recipient who
 *      does not remember signing up is told exactly when they did.
 *
 * ON THE `https` URI IN `List-Unsubscribe`. Decision A9 forbids HTTP links in anything we send,
 * because a link on an unwhitelisted domain does not load. That rule is about what a HUMAN is
 * asked to click. RFC 8058 one-click is followed by the recipient's MAIL PROVIDER (Gmail's
 * servers), never by the recipient's filtered browser, and the header is not rendered as body
 * text. `List-Unsubscribe-Post` is meaningless without an https target — RFC 8058 §3.1 — so
 * emitting the Post header with a mailto-only URI would be decoration. Both are emitted, and
 * `http/routes/unsubscribe.oneclick.ts` makes the https half real.
 */
import { RLM, formatIsraeliDateTime } from '../../lib/hebrew.ts';
import { inboundAddress } from '../tenant/senderIdentity.ts';
import type { Header } from '../../ports/types.ts';
import { footerLines as preferenceFooterLines } from '../../i18n/preferences.he.ts';

export type FooterInput = {
  ownerName: string;
  /** The identification line AC-B6 requires: business/organisation name + a contact detail. */
  ownerContact: string;
  tenantSlug: string;
  platformMailDomain: string;
  /** The recipient's OWN unsubscribe token. Never a broadcast-wide one. */
  unsubscribeToken: string;
  /** When this person consented — the date printed in the message (note 5). */
  consentAt: Date | null;
  /** Under single opt-in the first line says "you asked to join", not "you confirmed". */
  consentMode: 'double_opt_in' | 'single_opt_in';
  /** Owner-added wording around the locked core (Settings §2.9 C). Never replaces it. */
  extraText?: string | null;
  /** The owner offers the preference centre: its address is printed under the removal lines. */
  preferences?: boolean;
};

/** The per-recipient unsubscribe address, `cust-<slug>+unsub-<token>@<platform domain>`. */
export const unsubscribeAddressFor = (input: FooterInput): string =>
  inboundAddress(input.tenantSlug, input.platformMailDomain, { kind: 'unsub', token: input.unsubscribeToken });

/** Who it is from. An owner whose own line opens with the business name is not made to say it twice. */
const senderLine = (name: string, contact: string): string => {
  const line = contact.trim();
  const said = line.startsWith(name.trim()) && /^($|[\s,.;:|·–—-])/.test(line.slice(name.trim().length));
  return said ? `${RLM}${line}` : `${name} · ${RLM}${contact}`;
};

/**
 * UX §4.8, verbatim. The copy is a legal artefact as much as a design one (AC-B6: identification
 * of the sender + opt-out instructions), so it is implemented as written and not paraphrased.
 */
export function renderFooter(input: FooterInput): string {
  const address = unsubscribeAddressFor(input);
  const reason = input.consentAt === null
    ? 'ההודעה נשלחה אליכם כי ביקשתם להצטרף לרשימת התפוצה.'
    : input.consentMode === 'single_opt_in'
      ? `ההודעה נשלחה אליכם כי ביקשתם להצטרף לרשימת התפוצה ב-${formatIsraeliDateTime(input.consentAt).date}.`
      : `ההודעה נשלחה אליכם כי אישרתם הצטרפות לרשימת התפוצה ב-${formatIsraeliDateTime(input.consentAt).date}.`;

  const lines = [
    '',
    '--',
    senderLine(input.ownerName, input.ownerContact),
    reason,
    '',
    'להסרה מהרשימה, שלחו מייל ריק לכתובת:',
    // §4.0 rule 8: a line that opens with an LTR token is prefixed with U+200F so it does not
    // visually jump in an RTL message.
    `${RLM}${address}`,
    'ההסרה מיידית ואוטומטית. אין צורך לכתוב דבר בגוף ההודעה.',
    '',
    `אפשר גם פשוט להשיב להודעה הזו במילה "הסר" ו${input.ownerName} יסיר אתכם.`,
  ];

  // After the removal lines, never before or between them: leaving stays the first and easiest thing here.
  if (input.preferences) {
    lines.push(...preferenceFooterLines(`${RLM}${inboundAddress(input.tenantSlug, input.platformMailDomain, { kind: 'prefs', token: null })}`));
  }

  const extra = (input.extraText ?? '').trim();
  if (extra !== '') lines.push('', extra);

  return lines.join('\n');
}

/**
 * F1 note 4. `List-Unsubscribe` carries the mailto FIRST — it is the path that actually works for
 * this audience — and the https one-click target second, which is what makes
 * `List-Unsubscribe-Post` meaningful (RFC 8058).
 */
export function unsubscribeHeaders(input: FooterInput & { appBaseUrl: string }): Header[] {
  const mailto = `<mailto:${unsubscribeAddressFor(input)}>`;
  const base = trimTrailingSlash(input.appBaseUrl);

  // RFC 8058 §3.1: the one-click URI must be **https**. A plain-http target would ask a mail
  // provider to POST an unsubscribe over a channel anyone on the path can read and rewrite, and
  // Gmail will not honour it anyway. So on a non-https base URL (a dev box) we emit the mailto
  // alone and DROP `List-Unsubscribe-Post` with it — a Post header with no https target is a
  // claim we cannot back, and this file's job is to make the header true.
  if (!base.toLowerCase().startsWith('https://')) return [{ name: 'List-Unsubscribe', value: mailto }];

  const oneClick = `<${base}${oneClickPath(input.tenantSlug, input.unsubscribeToken)}>`;
  return [
    { name: 'List-Unsubscribe', value: `${mailto}, ${oneClick}` },
    { name: 'List-Unsubscribe-Post', value: 'List-Unsubscribe=One-Click' },
  ];
}

/**
 * The route `http/routes/unsubscribe.oneclick.ts` answers on. One place defines the shape.
 *
 * The SLUG is in the path, and not for cosmetics: the one-click handler has no tenant yet, and
 * `subscribers` is a TENANT-class table the pre-resolution (system) pool holds no GRANT on. The
 * slug is what `tenants` — which the system pool CAN read — is looked up by, exactly as the
 * inbound address grammar does it. Without it the route would need a cross-tenant read of the
 * subscriber list, which is the one thing architecture §5 exists to make impossible.
 */
export const oneClickPath = (tenantSlug: string, token: string): string => `/u/${tenantSlug}/${token}`;

const trimTrailingSlash = (url: string): string => url.replace(/\/+$/, '');

/**
 * Assemble the message body a recipient receives: the owner's text, then the footer. Kept
 * separate from `renderFooter` so the composer's preview and the send path share one function
 * and a reviewer can see there is no second way to build a broadcast body.
 */
export function renderBroadcastBody(bodyText: string, footer: string): string {
  return `${bodyText.replace(/\s+$/, '')}\n${footer}\n`;
}
