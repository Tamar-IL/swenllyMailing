/**
 * apps/api/src/domain/team/roles.ts — the roles of a team, and the areas an owner may limit an editor to. What each may reach is
 * `http/editorAccess.ts`. A role or an area this file does not know gives nothing.
 */
export const ROLES = ['owner', 'member', 'viewer', 'bookkeeper'] as const;
/** `member` is an editor. */
export type Role = (typeof ROLES)[number];
export const isRole = (v: unknown): v is Role => (ROLES as readonly unknown[]).includes(v);

export const AREAS = ['campaigns', 'automations', 'subscribers', 'files', 'reports'] as const;
export type Area = (typeof AREAS)[number];

/** What a member row says about a person: as stored, so a value written by a later release is not mistaken for one of these. */
export type Standing = { role: string; areas: readonly string[] | null };

/** The areas a request asks for. `null` = no limit (all of them ticked is the same). `undefined` = not a list this release can keep. */
export function readAreas(role: Role, v: unknown): Area[] | null | undefined {
  if (v === undefined || v === null) return null;
  if (role !== 'member' || !Array.isArray(v) || v.length === 0 || v.some((x) => !(AREAS as readonly unknown[]).includes(x))) return undefined;
  const chosen = AREAS.filter((a) => v.includes(a));
  return chosen.length === AREAS.length ? null : chosen;
}

const writes = (area: string): string => `(m.role = 'owner' OR (m.role = 'member' AND (m.areas IS NULL OR ${area} = ANY (m.areas))))`;
/** The owner, or an editor whose areas include the mailings: who may be told about a draft of one. `m` is `tenant_members`. */
export const WRITES_CAMPAIGNS_SQL = writes(`'campaigns'`);
/** The same for one message, by what it is: `worksOn` of `http/editorAccess.ts`. An id that is no message counts as a mailing. */
export const writesMessageSql = (id: string): string =>
  writes(`CASE WHEN EXISTS (SELECT 1 FROM broadcasts w WHERE w.tenant_id = m.tenant_id AND w.id = ${id} AND w.automation_id IS NOT NULL) THEN 'automations' ELSE 'campaigns' END`);
