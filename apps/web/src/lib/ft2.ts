/**
 * apps/web/src/lib/ft2.ts — the pure rules of the FT-2 Phase 2 screens (groups, templates, test
 * send, the review-bound send). No React, no fetch: each is tested on its own.
 */
import * as he from '../i18n/he.ts';
import { plural } from './format.ts';

// ---------------------------------------------------------------------------------------------
// File blocks: a template is text only (decision P2-2). Nothing is dropped silently.
// ---------------------------------------------------------------------------------------------

/** The token the API refuses (`templatesPure.FILE_BLOCK`). Any occurrence, whitespace tolerant. */
const FILE_TOKEN = /\{\{\s*swenlly\s*:/i;
const RULE = /^─{10,}\s*$/;
const FILE_LABEL = new RegExp(`^\\s*${he.files.fileLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(.+?)\\s*(?:\\([^)]*\\))?\\s*$`);

export type RemovedBlock = { kind: 'block'; name: string | null } | { kind: 'pointer' };
export type StripResult = { text: string; removed: RemovedBlock[]; clean: boolean };

export const hasFileBlock = (text: string): boolean => FILE_TOKEN.test(text);

/**
 * Remove every file block from `text` and say what was removed. A "block" is the composer's own
 * two-button block (a rule line, the file line, the placeholder, a rule line); any other
 * `{{swenlly:...}}` token is removed on its own as a "pointer". `clean` is the post-condition the
 * caller must check: if a token survived, the save must not be attempted.
 */
export function removeFileBlocks(text: string): StripResult {
  const lines = text.split('\n');
  const out: string[] = [];
  const removed: RemovedBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (RULE.test(line)) {
      // Find the closing rule; the segment is a file block only if it carries the token.
      let j = i + 1;
      while (j < lines.length && !RULE.test(lines[j]!)) j += 1;
      if (j < lines.length) {
        const segment = lines.slice(i + 1, j);
        if (segment.some((l) => FILE_TOKEN.test(l))) {
          let name: string | null = null;
          for (const l of segment) {
            const m = FILE_LABEL.exec(l);
            if (m) { name = m[1]!.trim(); break; }
          }
          removed.push({ kind: 'block', name });
          i = j + 1;
          continue;
        }
      }
    }
    out.push(line);
    i += 1;
  }
  let result = out.join('\n');
  // Whatever token is left stands alone: remove it (to the end of its line when unterminated).
  result = result.replace(/\{\{\s*swenlly\s*:[^\n]*?(?:\}\}|$)/gim, () => { removed.push({ kind: 'pointer' }); return ''; });
  if (removed.length > 0) result = result.replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').replace(/\s+$/, '');
  return { text: result, removed, clean: !FILE_TOKEN.test(result) };
}

/** "בלוק הקובץ "קטלוג.pdf" ובלוק קובץ" — what the owner is told was left out of the template. */
export function describeRemoved(removed: RemovedBlock[]): string {
  const parts = removed.map((r) => {
    if (r.kind === 'pointer') return he.tmpl.removedPointer;
    return r.name ? he.interpolate(he.tmpl.removedOne, { name: r.name }).join('') : he.tmpl.removedUnnamed;
  });
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')}${he.tmpl.removedJoin}${parts[parts.length - 1]}`;
}

// ---------------------------------------------------------------------------------------------
// Test-send waits
// ---------------------------------------------------------------------------------------------

/** `retryAfterMinutes` as the owner reads it: minutes under an hour, otherwise hours (rounded up). */
export function waitText(minutes: number): string {
  const m = Math.max(1, Math.ceil(minutes));
  if (m < 60) return plural(m, he.testSend.whenMinutes);
  return plural(Math.ceil(m / 60), he.testSend.whenHours);
}

// ---------------------------------------------------------------------------------------------
// Audience
// ---------------------------------------------------------------------------------------------

/** What the owner has chosen is complete only when a kind is set, and a group names a group. */
export const audienceComplete = (a: { kind: 'all' | 'group' | null; groupId: string | null }): boolean =>
  a.kind === 'all' || (a.kind === 'group' && a.groupId !== null);

/** Strip the label the composer shows as a locked prefix, from a stored subject. */
export function stripSubjectLabel(subject: string): string {
  const prefix = `[${he.composer.advertisingPrefix}]`;
  const s = subject.trimStart();
  return s.startsWith(prefix) ? s.slice(prefix.length).trimStart() : subject;
}

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

import { ApiError } from './api.ts';

export const codeOf = (err: unknown): string | null => (err instanceof ApiError ? err.code : null);

/** The sentence for a network failure vs anything else the screen has no specific copy for. */
export const fallbackMessage = (err: unknown, generic: string): string =>
  (err instanceof ApiError && err.isOffline ? he.errors.offline : generic);

/** The four pauses the owner can lift by choosing an audience, reviewing again and sending (S-1). */
export const RESUMABLE_PAUSES = ['audience_changed', 'audience_empty', 'audience_group_unusable', 'audience_unchosen'] as const;
export const isResumablePause = (reason: string | null | undefined): boolean =>
  reason !== null && reason !== undefined && (RESUMABLE_PAUSES as readonly string[]).includes(reason);

// ---------------------------------------------------------------------------------------------
// A paused broadcast, read in ONE place (doc 24, gates 76/77): the label, whether it can go on,
// and the two counts. Every screen that talks about a pause (the list, the composer) goes through
// `pauseView`, so the screen, the pause email and the copy cannot disagree.
// ---------------------------------------------------------------------------------------------

export type PauseInput = {
  pausedReason?: string | null;
  /** The server's verdict on "can continue now"; absent until the API ships it. */
  resumable?: boolean | undefined;
  /** The server's count with the pause email's definition; absent until the API ships it. */
  alreadyReceived?: number | undefined;
  remaining?: number | undefined;
  outcomes?: { sent: number; delivered: number; bounced: number; complained: number } | undefined;
  paced?: { sent: number; total: number } | undefined;
};

/** The reasons the server can write (the DB CHECK). Anything else is a legacy or unknown pause. */
const KNOWN_REASONS = ['owner_inactive', 'operator', 'unrecorded', ...RESUMABLE_PAUSES] as const;
export type PauseReason = (typeof KNOWN_REASONS)[number] | 'unknown';

/**
 * "Already received" = left the building: sent, delivered, bounced, complained. It is the definition
 * the pause email uses (critic 77 P2-m4), not the report's `paced.sent` (sent + delivered only).
 */
export function alreadyReceived(b: PauseInput): number {
  if (typeof b.alreadyReceived === 'number') return b.alreadyReceived;
  if (b.outcomes) return b.outcomes.sent + b.outcomes.delivered + b.outcomes.bounced + b.outcomes.complained;
  return b.paced?.sent ?? 0;
}

export type PauseView = {
  reason: PauseReason;
  /** The sentence for the reason. Says "stopped by the Swenlly team" only for `operator`. */
  label: string;
  /** Can the owner go on from here (review, then send to the people who are left). */
  resumable: boolean;
  /** Resuming continues the SAME materialised list: the audience is fixed and nobody is mailed twice. */
  continuesSameList: boolean;
  received: number;
  remaining: number;
};

export function pauseView(b: PauseInput): PauseView {
  const raw = b.pausedReason ?? null;
  const reason: PauseReason = (KNOWN_REASONS as readonly string[]).includes(raw ?? '') ? (raw as PauseReason) : 'unknown';
  const received = alreadyReceived(b);
  const remaining = typeof b.remaining === 'number' ? b.remaining : Math.max(0, (b.paced?.total ?? 0) - received);
  const resumable = typeof b.resumable === 'boolean' ? b.resumable : isResumablePause(raw);
  return {
    reason,
    label: he.pausedBroadcast.reasons[reason] ?? he.pausedBroadcast.reasons['legacy']!,
    resumable,
    continuesSameList: reason === 'owner_inactive',
    received, remaining,
  };
}

/**
 * Whether the assistant is switched on for this account. It is never on before Phase 4, so every
 * line that talks about the assistant is hidden until the API says otherwise (critic m-3).
 */
export const assistantEnabled = (me: { tenant: { assistantEnabled?: boolean } }): boolean =>
  me.tenant.assistantEnabled === true;

