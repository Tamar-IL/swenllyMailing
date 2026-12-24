/**
 * apps/api/src/domain/broadcast/draftSteps.ts — what a draft still needs, for the step line of the campaigns list.
 *
 * It answers with the SAME facts the send gate uses (`compose.ts#scheduleSend`): the stored lint, the stored choice, the
 * choosable groups, the sendable count. It is a hint about where to go next, never a permission: the gate decides again.
 */
import { stripAdvertisingLabel } from '../templates/templatesPure.ts';
import type { LintFinding } from './filterLint.ts';

export type ContentMissing = 'no_subject' | 'unfinished' | 'empty' | 'blocked';
export type AudienceMissing = 'unchosen' | 'group_gone' | 'group_unusable' | 'group_empty' | 'nobody';
export type DraftSteps = {
  content: { done: boolean; missing: ContentMissing | null };
  audience: { done: boolean; missing: AudienceMissing | null };
  /** `ready`: both steps before it are done. `warnings`: findings the owner has not acknowledged yet. */
  send: { ready: boolean; warnings: number };
};

export type DraftFacts = {
  subject: string; bodyText: string; /** Blocks were begun and not finished. */ unfinished: boolean; lintFindings: readonly Pick<LintFinding, 'severity'>[]; acknowledged: boolean;
  audienceKind: 'all' | 'group' | null; groupGone: boolean;
  /** The chosen group can receive mail: saved by the owner and not archived. */
  groupUsable: boolean;
  hasChoosableGroups: boolean;
  /** Who would receive it now; `null` = not known (a smart group is refreshed only when the send is reviewed). */
  sendable: number | null;
};

export function draftSteps(f: DraftFacts): DraftSteps {
  const content: ContentMissing | null = stripAdvertisingLabel(f.subject) === '' ? 'no_subject'
    : f.unfinished ? 'unfinished'
    : f.bodyText.trim() === '' ? 'empty'
      : f.lintFindings.some((x) => x.severity === 'block') ? 'blocked' : null;
  const audience: AudienceMissing | null = f.audienceKind === null && f.groupGone ? 'group_gone'
    : f.audienceKind === null && f.hasChoosableGroups ? 'unchosen'
      : f.audienceKind === 'group' && !f.groupUsable ? 'group_unusable'
        : f.sendable === 0 ? (f.audienceKind === 'group' ? 'group_empty' : 'nobody') : null;
  return {
    content: { done: content === null, missing: content },
    audience: { done: audience === null, missing: audience },
    send: { ready: content === null && audience === null, warnings: f.acknowledged ? 0 : f.lintFindings.filter((x) => x.severity === 'warn').length },
  };
}
