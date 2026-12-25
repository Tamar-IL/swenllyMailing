/**
 * apps/web/src/components/templateParts.tsx — pieces shared by the template list, the editor and
 * the composer's "save as template" dialog: the lint findings list, the refusal copy, and the
 * locked footer.
 */
import { IconLock } from './icons.tsx';
import { InfoStrip } from './status.tsx';
import { findingToLintItem, SampleLinks } from './narration.tsx';
import { designRefusal } from './designer/designErrors.ts';
import { main as he } from '../i18n/index.ts';
import { ApiError, type LintFinding } from '../lib/api.ts';
import { codeOf, fallbackMessage } from '../lib/ft2.ts';

export type TemplateRefusal = {
  code: string | null;
  text: string;
  /** `template_lint_blocked`: what stopped the save, one finding per line. */
  blocking: LintFinding[];
  /** `template_name_taken`: the template that already holds the name. */
  existingId: string | null;
};

/** The sentence (and its payload) for any refusal the template routes can return. */
export function templateRefusal(err: unknown): TemplateRefusal {
  const code = codeOf(err);
  const d = err instanceof ApiError ? err.detail : {};
  const base = { code, blocking: [] as LintFinding[], existingId: null as string | null };
  if (code === 'template_lint_blocked') {
    const blocking = (Array.isArray(d['blocking']) ? d['blocking'] : []) as LintFinding[];
    const first = blocking[0] ? findingToLintItem(blocking[0]).what : '';
    const text = blocking.length === 1 && first
      ? he.interpolate(he.tmpl.lintBlocked, { what: first.replace(/\.$/, '') }).join('')
      : he.interpolate(he.tmpl.lintBlockedMany, { n: blocking.length || 1 }).join('');
    return { ...base, text, blocking };
  }
  if (code === 'template_name_taken') {
    return { ...base, text: he.tmpl.refusal['template_name_taken']!, existingId: typeof d['existingTemplateId'] === 'string' ? d['existingTemplateId'] : null };
  }
  if (code && he.tmpl.refusal[code]) {
    const max = d['max'];
    return { ...base, text: he.interpolate(he.tmpl.refusal[code]!, { max: typeof max === 'number' ? max : '' }).join('') };
  }
  const designed = designRefusal(err, null);
  if (designed) return { ...base, text: designed.message };
  if (code === 'owner_only') return { ...base, text: he.tmpl.ownerOnly };
  if (code === 'template_not_saved') return { ...base, text: he.tmpl.notSaved };
  return { ...base, text: fallbackMessage(err, he.tmpl.saveFailed) };
}

export function FindingList({ findings, title, onSample }: { findings: LintFinding[]; title: string; onSample?: ((words: string) => void) | undefined }) {
  if (findings.length === 0) return null;
  return (
    <div>
      <p><strong>{title}</strong></p>
      <ul>
        {findings.map((f, i) => {
          const item = findingToLintItem(f);
          return (
            <li key={`${f.rule}-${i}`}>
              {item.what}{item.why ? ` ${item.why}` : ''}{item.fix ? ` ${item.fix}` : ''}
              {item.samples && onSample ? <SampleLinks samples={item.samples} onSample={onSample} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A refusal as the screen shows it: one sentence, then the findings when the lint was the cause. */
export function RefusalStrip({ refusal }: { refusal: TemplateRefusal }) {
  return (
    <InfoStrip tone="warn">
      <p role="alert">{refusal.text}</p>
      <FindingList findings={refusal.blocking} title={he.tmpl.findingsBlocking} />
    </InfoStrip>
  );
}

/** The footer every send appends, shown around the text and never inside it (visual 23 §7.5). */
export function LockedFooter({ text }: { text: string | null }) {
  return (
    <div role="group" aria-label={he.tmpl.footerLabel}>
      <div className="locked-footer__label"><IconLock size={14} />{he.tmpl.footerLabel}</div>
      {text !== null
        ? <pre className="locked-footer" aria-readonly="true" dir="rtl" lang="he">{text}</pre>
        : <p className="footnote">{he.tmpl.footerPending}</p>}
    </div>
  );
}
