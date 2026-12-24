/**
 * apps/api/src/jobs/handlers/digest.ts — D9: turn one `send_owner_digest` job into one
 * `send_mail` job carrying the owner's daily digest.
 *
 * WHY THIS JOB EXISTS SEPARATELY FROM `send_mail` ITSELF, and does not just enqueue `send_mail`
 * directly from the scheduler: `domain/digest/read.ts`'s aggregate reads need a TENANT-SCOPED
 * transaction (`db.withTenant`), which `domain/digest/schedule.ts`'s tick-driven scheduler
 * deliberately does not open (it runs on the SYSTEM connection across every tenant at once, like
 * `schedulePurges`). Splitting "decide who is due" (no tenant transaction) from "read this one
 * tenant's numbers and compose the mail" (one tenant transaction) is the same shape
 * `sendBroadcastHandler` already uses for `send_broadcast`.
 *
 * WHY THE DIGEST'S CONTENT IS COMPUTED HERE AND CARRIED INTO `send_mail`'S PAYLOAD, rather than
 * `send_mail` re-deriving it from `tenantId + at` the way `buildOutbound` does for every other
 * template: this job's aggregate counts are a snapshot of a SPECIFIC WINDOW
 * (`[windowStart, windowEnd)`), not a fact reproducible from "this tenant, at this instant" the
 * way `{ownerName}` or a formatted date is. Recomputing at an arbitrary later retry/resend time
 * would silently answer a DIFFERENT question (a different window, possibly a different day's
 * data) — the wrong failure direction for a message whose whole job is telling the owner exactly
 * what happened in one specific 24h period. So the composed `DigestContent` (Hebrew sentences,
 * already rendered by the pure `composeDigest`) is carried through `send_mail`'s payload as DATA,
 * the one deliberate exception to `domain/mail/send.ts`'s "the payload carries the template id and
 * its parameters, never the rendered text" rule — see that file's header for why the rule exists
 * for every OTHER template, and `domain/mail/templates.ts`'s `TemplateParams.digest` field for
 * where this value lands.
 *
 * TWO IDEMPOTENCY KEYS, ONE INDEX. `send_owner_digest`'s own key
 * (`digest-<tenantId>-<dateKey>`, set by `domain/digest/schedule.ts`) stops the SCHEDULER from
 * ever running this tenant's digest for this day twice. That alone does not stop a RETRY of this
 * handler (a lease lost after `enqueueMail` committed but before `queue.complete` ran) from
 * enqueueing a SECOND `send_mail` job — `jobs_idempotency` only blocks a key while its row is
 * `queued`/`running`, and by the time of a retry the first `send_mail` may already be `done`. So
 * the `send_mail` job below gets its OWN key, `digest-mail-<tenantId>-<dateKey>` — note the SAME
 * `digest-` prefix, which migration 0130's `jobs_idempotency_digest_forever` index matches on the
 * key text alone, independent of `kind`. One migration, two job kinds, both "at most once per
 * tenant per day, forever" — by construction, not by two separate defences.
 */
import type { JobHandler } from '../worker.ts';
import type { JobRecord } from '../queue.ts';
import type { Db } from '../../db/pool.ts';
import type { Queue } from '../../jobs/queue.ts';
import { findTenantById } from '../../domain/tenant/resolveAddress.ts';
import { parseTenantSettings } from '../../domain/tenant/settings.ts';
import { readDigestInput } from '../../domain/digest/read.ts';
import { composeDigest } from '../../domain/digest/compose.ts';
import { uiLangOfAddress } from '../../domain/auth/uiLang.ts';
import { enqueueMail } from '../../domain/mail/send.ts';

/** `https://app.swenlly.test` -> `app.swenlly.test` — a scheme would trip `assertTemplateRules`'s
 *  A9 link check (`domain/mail/templates.ts`), and the §4.11 sample's own home-page reference is
 *  plain domain text, not a clickable URL, on purpose (that file's `ltrLine` note). */
const stripScheme = (url: string): string => url.replace(/^https?:\/\//i, '');

export type SendOwnerDigestPayload = { windowStart: string; windowEnd: string };

export function sendOwnerDigestHandler(deps: { db: Db; queue: Queue; appBaseUrl: string }): JobHandler {
  return async (job: JobRecord) => {
    const payload = job.payload as unknown as SendOwnerDigestPayload;
    if (!job.tenantId || !payload?.windowStart || !payload?.windowEnd) {
      throw new Error('send_owner_digest: payload must carry a tenantId, windowStart and windowEnd');
    }
    const tenantId = job.tenantId;
    const windowStart = new Date(payload.windowStart);
    const windowEnd = new Date(payload.windowEnd);
    if (Number.isNaN(windowStart.getTime()) || Number.isNaN(windowEnd.getTime()) || windowStart >= windowEnd) {
      throw new Error(`send_owner_digest: malformed window [${payload.windowStart}, ${payload.windowEnd})`);
    }

    const tenant = await deps.db.withSystem((tx) => findTenantById(tx, tenantId));
    if (!tenant) throw new Error(`send_owner_digest: tenant ${tenantId} no longer exists`);

    // Defensive re-check: the owner may have turned the digest off in the minutes between
    // `scheduleOwnerDigests` enqueueing this job and a worker picking it up. Not an error — a
    // digest correctly NOT sent is success, not a failure to retry.
    const settings = parseTenantSettings(tenant.settings);
    if (!settings.digestEnabled) return;

    const homeUrl = `${stripScheme(deps.appBaseUrl)}/home`;
    const dateKey = payload.windowEnd.slice(0, 10);

    const lang = await uiLangOfAddress(deps.db, tenant.ownerEmail);
    await deps.db.withTenant(tenantId, async (tx) => {
      const input = await readDigestInput(tx, { start: windowStart, end: windowEnd }, homeUrl);
      const content = composeDigest(input, lang);
      await enqueueMail(tx, deps.queue, {
        templateId: 'owner_digest',
        to: tenant.ownerEmail,
        tenantId,
        // B3: the footer's stop instruction is a settings-toggle seam, not a reply keyword
        // (`domain/mail/templates.ts`'s `ownerDigest` — see its own comment), so the ordinary
        // `bare` machine slot is the right Reply-To regardless: it is the address the existing
        // classifier already reads for every OTHER unrecognised-command case, and a reply here
        // lands somewhere audited rather than at the owner's own broadcast mailbox.
        replyTo: { kind: 'bare' },
        at: windowEnd.toISOString(),
        params: { digest: content, lang },
      }, { idempotencyKey: `digest-mail-${tenantId}-${dateKey}` });
    });
  };
}
