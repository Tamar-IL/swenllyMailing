/**
 * apps/api/src/domain/preferences/held.ts: who is held out of a message by their own choice, as SQL, in one place.
 *
 * WHAT "TO EVERYONE" MEANS. A reader's numbered list has the topics and one more line, "general updates". Answering
 * without that number means they do not get mail that is not one of the topics. So:
 *   - a mailing to everyone reaches whoever did not turn general updates off;
 *   - a mailing to a group reaches its members who picked that group, or who were never asked about it and did not turn
 *     general updates off. A topic they saw and left out stays out, even if the owner adds them to the group again;
 *   - with the owner's "only topics", a mailing to everyone also leaves out whoever is in no topic at all;
 *   - a break holds everything, including automations, until its date;
 *   - an automation is otherwise held only when it starts from a topic the reader left out.
 *
 * AN ANSWER CAN ONLY REMOVE FROM AN APPROVED MAILING. Every test is made twice: against the answer that holds now and
 * against the one that held when the owner approved the list (`approvedRef`). `p.at <= NULL` selects nothing, so a
 * message that was never approved (a count on a screen, an automation) is judged by now alone.
 *
 * Only answers given since the person last joined count: whoever left and came back starts clean.
 * Every `...Ref` is SQL written in this codebase (a parameter or a column), never a value. `s` is the subscriber row.
 */
/** The answer that holds, or held at `until`: no row when they never answered since joining. */
export const answerSql = (until: string): string => `SELECT p.picked, p.offered, p.general, p.paused_until FROM preference_changes p
    WHERE p.tenant_id = s.tenant_id AND p.subscriber_id = s.id AND p.at >= s.activated_at AND ${until} ORDER BY p.seq DESC LIMIT 1`;

const either = (approvedRef: string | null, where: string): string => {
  const now = `EXISTS (SELECT 1 FROM (${answerSql('true')}) v WHERE ${where})`;
  return approvedRef === null ? now : `(${now} OR EXISTS (SELECT 1 FROM (${answerSql(`p.at <= ${approvedRef}`)}) v WHERE ${where}))`;
};

export const pausedSql = (atRef: string, approvedRef: string | null = null): string => either(approvedRef, `v.paused_until > ${atRef}`);

const PREFS = `(SELECT t.settings -> 'preferences' FROM tenants t WHERE t.id = s.tenant_id)`;
const topicIds = `SELECT (x ->> 'groupId')::uuid FROM jsonb_array_elements(${PREFS} -> 'topics') x`;

/**
 * The owner's "only topics": nobody who is in no topic. A topic counts when they picked it, or are in its group and were
 * never asked about it.
 */
const inNoTopic = (approvedRef: string | null): string => {
  const member = `EXISTS (SELECT 1 FROM group_members pm WHERE pm.tenant_id = s.tenant_id AND pm.subscriber_id = s.id AND pm.group_id = t.id
                ${approvedRef === null ? '' : `AND (${approvedRef} IS NULL OR pm.added_at <= ${approvedRef})`})`;
  const none = (until: string): string => `NOT EXISTS (SELECT 1 FROM (${topicIds}) t(id) WHERE COALESCE(
      (SELECT t.id = ANY(v.picked) OR (NOT t.id = ANY(v.offered) AND ${member}) FROM (${answerSql(until)}) v), ${member}))`;
  const then = approvedRef === null ? '' : ` OR (${approvedRef} IS NOT NULL AND ${none(`p.at <= ${approvedRef}`)})`;
  return `(COALESCE((${PREFS} ->> 'enabled')::boolean AND (${PREFS} ->> 'topicsOnly')::boolean, false) AND (${none('true')}${then}))`;
};

/** A mailing: `groupRef` is the group it goes to, NULL for everyone. */
export const notChosenSql = (groupRef: string, approvedRef: string | null = null): string =>
  `(${either(approvedRef, `CASE WHEN ${groupRef} IS NULL THEN NOT v.general
       ELSE NOT (${groupRef} = ANY(v.picked)) AND (${groupRef} = ANY(v.offered) OR NOT v.general) END`)}
    OR (${groupRef} IS NULL AND ${inNoTopic(approvedRef)}))`;

/** An automation that starts from a group: held when that group is a topic the reader left out. */
export const leftOutSql = (groupRef: string): string => either(null, `${groupRef} = ANY(v.offered) AND NOT (${groupRef} = ANY(v.picked))`);
