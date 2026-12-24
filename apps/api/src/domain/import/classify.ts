/**
 * domain/import/classify.ts — assign every staged row its class (doc 20 section 2.4).
 *
 * Precedence, first match wins:
 *   invalid_syntax, duplicate_in_file, owner_address, platform_domain, role_address,
 *   already_on_list (ANY subscribers row, whatever its status), suppressed (any suppression, of this
 *   mailbox under ANY spelling: `a.b+7@gmail.com` is `ab@gmail.com`, see `address_key` in 0403; or an "I did not ask" to one of the account's forms),
 *   previously_invited (tombstone under ANY configured HMAC key), platform_blocked (global block
 *   list), otherwise new.
 *
 * Run twice on purpose: when the owner maps the columns (so the review shows real counts) and
 * again inside the commit path (so a suppression or inbound subscribe that arrived in between is
 * honoured, and a changed count re-opens the review: 409 review_changed).
 */
import type { Tx } from '../../db/pool.ts';
import { byteaArrayLiteral, hmacAll, type ContactHmacRing } from '../../lib/contactHmac.ts';
import { isPlatformDomainAddress } from '../subscribe/subscribe.ts';
import { cleanName, normaliseEmail } from './normalise.ts';

export type RowClass =
  | 'new' | 'owner_excluded' | 'invalid_syntax' | 'role_address' | 'platform_domain' | 'owner_address' | 'duplicate_in_file'
  | 'already_on_list' | 'suppressed' | 'previously_invited' | 'platform_blocked';

/** `fields`: columns that go into the owner's own fields. Absent when there are none, so an older digest still matches. */
export type Mapping = { email: number; name?: number | null; group?: number | null; groupName?: string | null; fields?: FieldColumn[] };
export type FieldColumn = { fieldId: string; column: number };

export type ClassifyDeps = {
  hmac: ContactHmacRing; platformMailDomain: string; roleLocalParts: readonly string[];
};

const CHUNK = 1000;

export function isRoleAddress(email: string, roleLocalParts: readonly string[]): boolean {
  const local = email.slice(0, email.lastIndexOf('@'));
  return roleLocalParts.includes(local) || local.startsWith('list-');
}

/** Counts the OWNER may see: the three "we will not invite them" classes are one merged number (R1). */
export function ownerCounts(raw: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = k === 'suppressed' || k === 'previously_invited' || k === 'platform_blocked' ? 'not_invitable' : k === 'owner_excluded' ? 'excluded' : k;
    out[key] = (out[key] ?? 0) + v;
  }
  return out;
}

export async function classifyBatch(
  tx: Tx, deps: ClassifyDeps, tenantId: string, batchId: string,
  ownerAddresses: readonly string[],
): Promise<Record<string, number>> {
  const owners = new Set(ownerAddresses.map((a) => a.toLowerCase()));
  const excluded = new Set((await tx.query<{ e: string[] }>(`SELECT excluded_emails AS e FROM import_batches WHERE tenant_id = $1 AND id = $2`, [tenantId, batchId])).rows[0]?.e ?? []);
  const seen = new Map<string, number>();           // address -> first row that holds it (excluded addresses never hold one)
  const counts: Record<string, number> = {};
  let after = 0;
  for (;;) {
    const page = await tx.query<{ row_no: number; email: string | null }>(
      `SELECT row_no, email::text AS email FROM import_rows
        WHERE tenant_id = $1 AND batch_id = $2 AND row_no > $3 ORDER BY row_no LIMIT ${CHUNK}`,
      [tenantId, batchId, after]);
    if (page.rows.length === 0) break;
    after = page.rows[page.rows.length - 1]!.row_no;

    const emails = page.rows.map((r) => r.email).filter((e): e is string => e !== null);
    const [onList, suppressed, invited, blocked] = await Promise.all([
      emails.length === 0 ? [] : tx.query<{ e: string }>(
        `SELECT email::text AS e FROM subscribers WHERE tenant_id = $1 AND email = ANY($2::citext[])`, [tenantId, emails]).then((r) => r.rows.map((x) => x.e)),
      emails.length === 0 ? [] : tx.query<{ e: string }>(
        `SELECT x.e FROM unnest($2::text[]) AS x(e) WHERE EXISTS (SELECT 1 FROM suppressions s WHERE s.tenant_id = $1 AND s.address_key = address_key(x.e))
              OR EXISTS (SELECT 1 FROM signup_form_submissions f WHERE f.tenant_id = $1 AND f.address_key = address_key(x.e) AND f.state = 'declined')`, [tenantId, emails]).then((r) => r.rows.map((x) => x.e)),
      lookupHmacs(tx, 'contact_attempts', tenantId, deps.hmac, emails),
      lookupHmacs(tx, 'blocklist', tenantId, deps.hmac, emails),
    ]);
    const onListSet = new Set(onList.map((e) => e.toLowerCase()));
    const suppressedSet = new Set(suppressed.map((e) => e.toLowerCase()));

    const updates: Array<[number, RowClass, number | null]> = [];
    for (const r of page.rows) {
      const e = r.email;
      let cls: RowClass;
      if (e === null) cls = 'invalid_syntax';
      else if (seen.has(e)) cls = 'duplicate_in_file';
      else if (owners.has(e)) cls = 'owner_address';
      else if (isPlatformDomainAddress(e, deps.platformMailDomain)) cls = 'platform_domain';
      else if (isRoleAddress(e, deps.roleLocalParts)) cls = 'role_address';
      else if (onListSet.has(e)) cls = 'already_on_list';
      else if (suppressedSet.has(e)) cls = 'suppressed';
      else if (invited.has(e)) cls = 'previously_invited';
      else if (blocked.has(e)) cls = 'platform_blocked';
      else cls = 'new';
      // The owner's exclusion is on the ADDRESS: every row of it that would be `new` goes out (a later duplicate included); the address then holds no place in the file.
      if (e !== null && excluded.has(e) && cls === 'new') cls = 'owner_excluded';
      const dupOf = cls === 'duplicate_in_file' && e !== null ? seen.get(e) ?? null : null;
      if (e !== null && cls !== 'owner_excluded' && !seen.has(e)) seen.set(e, r.row_no);
      counts[cls] = (counts[cls] ?? 0) + 1;
      updates.push([r.row_no, cls, dupOf]);
    }
    await tx.query(
      `UPDATE import_rows r SET class = u.cls::import_row_class, dup_of_row = u.dup
         FROM unnest($3::int[], $4::text[], $5::int[]) AS u(row_no, cls, dup)
        WHERE r.tenant_id = $1 AND r.batch_id = $2 AND r.row_no = u.row_no`,
      [tenantId, batchId, updates.map((u) => u[0]), updates.map((u) => u[1]), updates.map((u) => u[2])]);
  }
  return counts;
}

/** The set of emails (of those given) present in the tombstone table / platform block list. */
async function lookupHmacs(
  tx: Tx, which: 'contact_attempts' | 'blocklist', tenantId: string, ring: ContactHmacRing, emails: string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (emails.length === 0) return out;
  const byHex = new Map<string, string>();
  for (const e of emails) for (const h of hmacAll(ring, e)) byHex.set(h.hmac.toString('hex'), e);
  const all = byteaArrayLiteral([...byHex.keys()].map((hex) => Buffer.from(hex, 'hex')));
  const r = which === 'contact_attempts'
    ? await tx.query<{ h: Buffer }>(
        `SELECT email_hmac AS h FROM contact_attempts WHERE tenant_id = $1 AND email_hmac = ANY($2::bytea[])`, [tenantId, all])
    : await tx.query<{ h: Buffer }>(`SELECT import_blocked_hmacs($1::bytea[]) AS h`, [all]);
  for (const row of r.rows) { const e = byHex.get(Buffer.from(row.h).toString('hex')); if (e) out.add(e); }
  return out;
}

/** Normalise one parsed table row through the mapping into (email, name, group). */
export function mapRow(cells: readonly string[], m: Mapping): { email: string | null; name: string | null; group: string | null } {
  const n = normaliseEmail(cells[m.email] ?? '');
  const g = m.group !== undefined && m.group !== null ? cleanName(cells[m.group], 40) : null;
  return {
    email: n.ok ? n.email : null,
    name: m.name !== undefined && m.name !== null ? cleanName(cells[m.name], 100) : null,
    group: g,
  };
}
