/**
 * apps/web/src/pages/Composer.tsx — UX §2.4, the composer SHELL.
 *
 * SCOPE, stated plainly at the top because it is the honest thing to do: the send path, the
 * server-authoritative lint and the 60-second cancel window are Phase 4's, built by another
 * engineer in a parallel worktree. What is built here is everything §2.4 specifies that is a
 * rendering concern, and it is built so that dropping in the write path is wiring rather than
 * redesign:
 *
 *   - **the recipient block**, read-only, first thing on the screen — AC-S4 as UI. There is no
 *     recipient control at all, because "the absence of a recipient picker is the strongest
 *     possible guarantee" that a broadcast reaches only this tenant's active subscribers (AC-B1);
 *   - **the subject field** with the locked `[פרסומת]` prefix chip when commercial labelling is on;
 *   - **the three preview tabs**, rendered in MAIL typography (visual §13.2), never the product's;
 *   - **the lint bar**, always visible including in its clean state, with two severities and a
 *     `שליחה` that is disabled WITH its reason beside it (§4.1, §4.12).
 *
 * The lint items rendered here come from the server when it exists; until then the bar shows the
 * checks this screen can make locally and says so. It never shows a green "passed" for a check
 * that did not run — visual §4.12's whole point is that an absent validation surface teaches the
 * owner that absence means "not checked yet".
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import {
  Button, EmptyState, Loading, TextArea, TextField,
} from '../components/primitives.tsx';
import { Tabs } from '../components/data.tsx';
import { InfoStrip, ScreenHeader, Section } from '../components/status.tsx';
import { MailPreview } from '../components/evidence.tsx';
import { LintBar, type LintItem } from '../components/narration.tsx';
import * as he from '../i18n/he.ts';
import { formatNumber } from '../lib/format.ts';
import type { HomeData, SettingsView } from '../lib/api.ts';
import { useMe, useQuery } from '../lib/hooks.tsx';

type PreviewTab = 'filtered' | 'emailOnly' | 'plain';

/**
 * The subset of the L-01…L-11 rule set that can be evaluated on the text alone, in the browser.
 *
 * §2.4 is explicit that the lint runs client-side for instant feedback **and** server-side at
 * send time, and that the server is authoritative. This function is only the first half. Rules
 * that need the composed document's structure (L-01/L-02 images, L-05/L-06 file blocks,
 * L-07 attachments, L-11 tracking pixels) belong to the editor and the server; they are NOT
 * silently reported as passing here — the bar's caption says which checks ran.
 */
export function localLint(input: {
  subject: string; body: string; commercialLabel: boolean; senderIdentityLine: string;
}): LintItem[] {
  const items: LintItem[] = [];

  // L-08 — subject empty or over 70 characters.
  if (input.subject.trim() === '' || input.subject.length > 70) {
    items.push({
      id: 'L-08', severity: 'warn',
      what: 'הנושא ארוך מדי או חסר.',
      why: 'בטלפון רואים רק את ההתחלה.',
      fix: 'קצרו ל-6–8 מילים.',
    });
  }

  // L-09 — commercial labelling on, but the prefix was removed by a paste.
  if (input.commercialLabel && !input.subject.startsWith(`[${he.composer.advertisingPrefix}]`)) {
    items.push({
      id: 'L-09', severity: 'block',
      what: 'חסר הסימון "פרסומת" בנושא.',
      why: 'החוק מחייב לסמן הודעה פרסומית, ובלי הסימון אסור לשלוח.',
      fix: 'השאירו את הסימון בתחילת הנושא.',
    });
  }

  // L-10 — the mandatory identity line is missing (only reachable via a Settings misconfig).
  if (input.senderIdentityLine.trim() === '') {
    items.push({
      id: 'L-10', severity: 'block',
      what: 'חסרים פרטי הזיהוי בתחתית ההודעה.',
      why: 'אסור לשלוח דיוור פרסומי בלי לזהות את השולח ובלי דרך להסיר.',
      fix: 'השלימו בהגדרות, במקטע "זהות השולח".',
    });
  }

  // L-04 — a link whose visible text is not the URL itself.
  const markdownLink = /\[[^\]]+\]\((https?:\/\/[^)]+)\)/.exec(input.body);
  if (markdownLink) {
    items.push({
      id: 'L-04', severity: 'block',
      what: 'הקישור מוסתר מאחורי מילים.',
      why: 'אם הקישור לא נפתח, הנמען לא יידע לאן היה אמור להגיע.',
      fix: 'הדביקו את הכתובת המלאה כטקסט גלוי.',
    });
  }

  // L-03 — a bare external link. A warning, not a block: it may be the right call for the
  // filtered-internet audience, and §2.4 grades it accordingly.
  const bareLink = /https?:\/\/\S+/.exec(input.body);
  if (bareLink && !markdownLink) {
    items.push({
      id: 'L-03', severity: 'warn',
      what: `יש קישור לאתר חיצוני.`,
      why: 'אצל נמענים עם אינטרנט מסונן הקישור פשוט לא ייפתח.',
      fix: 'אם זה קובץ — העלו אותו לכאן והוסיפו אותו כקובץ; כך הוא יגיע לכולם.',
    });
  }

  return items;
}

export function ComposerScreen() {
  const me = useMe();
  const home = useQuery<HomeData>('/api/home');
  const settings = useQuery<SettingsView>('/api/settings');

  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tab, setTab] = useState<PreviewTab>('filtered');
  const [acknowledged, setAcknowledged] = useState(false);

  const commercialLabel = settings.data?.settings.commercialLabel ?? true;
  const identityLine = settings.data?.settings.senderIdentityLine ?? '';
  const fullSubject = commercialLabel
    ? `[${he.composer.advertisingPrefix}] ${subject}`.trim()
    : subject;

  const lint = useMemo(
    () => localLint({ subject: fullSubject, body, commercialLabel, senderIdentityLine: identityLine }),
    [fullSubject, body, commercialLabel, identityLine]);
  const blocking = lint.filter((i) => i.severity === 'block');
  const warnings = lint.filter((i) => i.severity === 'warn');

  const footer = useMemo(() => {
    const core = (settings.data?.unsubscribeCore ?? '')
      .replace('{unsubscribeAddress}', `cust-${me.tenant.slug}+unsub-<אישי לכל נמען>@…`);
    return [
      '--',
      identityLine || '…',
      settings.data?.settings.unsubscribeIntro ?? '',
      core,
    ].filter(Boolean).join('\n');
  }, [settings.data, identityLine, me.tenant.slug]);

  if (home.loading && !home.data) return <Loading label={he.shell.loading} />;

  const active = home.data?.counters.active ?? 0;
  const pending = home.data?.counters.pending ?? 0;

  const canSend = blocking.length === 0 && (warnings.length === 0 || acknowledged);
  const disabledReason = blocking.length > 0
    ? he.composer.sendDisabledReason
    : warnings.length > 0 && !acknowledged
      ? he.composer.lintAck
      : he.composer.notBuiltBody;

  return (
    <>
      <ScreenHeader title={he.composer.title} />

      {/* Honest about the phase boundary, at the top, before anything else. */}
      <InfoStrip>
        <strong>{he.composer.notBuiltTitle}</strong> — {he.composer.notBuiltBody}
      </InfoStrip>

      <div className="composer">
        <div className="composer__pane">
          {/* AC-S4 / AC-B1 as UI: read-only, first thing on the screen, no control at all. */}
          <Section title={he.composer.recipients}>
            <p className="composer__recipients">
              {he.interpolate(he.composer.recipientsCount, { n: formatNumber(active) }).join('')}
            </p>
            <p className="composer__excluded">
              {he.interpolate(he.composer.recipientsExcluded, { n: formatNumber(pending) }).join('')}
            </p>
          </Section>

          <div className="composer__subject">
            {commercialLabel ? (
              // A locked, non-editable chip: the owner types AFTER it (§2.4).
              <span className="subject-prefix">[{he.composer.advertisingPrefix}]</span>
            ) : null}
            <TextField
              label={he.composer.subject}
              help={commercialLabel ? he.composer.advertisingHelp : undefined}
              value={subject}
              onChange={(e) => setSubject(e.currentTarget.value)}
            />
          </div>

          <TextArea
            label={he.composer.body}
            rows={14}
            value={body}
            onChange={(e) => setBody(e.currentTarget.value)}
          />

          {/* The absence of an image button is the cheapest filter-safety control we have (§2.4),
              so the toolbar is deliberately these two inserts and nothing else. */}
          <div className="composer__inserts">
            <Link to="/files" className="btn btn--secondary btn--sm">{he.composer.addFile}</Link>
          </div>

          <Section title={he.composer.footerPreview}>
            <pre className="paste-block paste-block--compact">{footer}</pre>
            <Link to="/settings" className="btn btn--text btn--sm">{he.composer.editSignature}</Link>
          </Section>
        </div>

        <div className="composer__pane">
          <Tabs<PreviewTab>
            ariaLabel={he.composer.previewFiltered}
            active={tab}
            onSelect={setTab}
            items={[
              { key: 'filtered', label: he.composer.previewFiltered },
              { key: 'emailOnly', label: he.composer.previewEmailOnly },
              { key: 'plain', label: he.composer.previewPlain },
            ]}
          />
          <p className="preview-caption">{he.composer.previewCaption}</p>
          {body.trim() === '' && subject.trim() === '' ? (
            <EmptyState title={he.composer.body} body={he.composer.notBuiltBody} />
          ) : (
            <MailPreview
              mode={tab === 'plain' ? 'plain' : 'rendered'}
              subject={fullSubject}
              body={`${body}\n\n${footer}`}
            />
          )}
        </div>
      </div>

      {/* Always visible, including clean (§4.12), and the disabled send states its reason. */}
      <div className="composer__footer">
        <LintBar items={lint} acknowledged={acknowledged} onAcknowledge={setAcknowledged} />
        <Button variant="primary" disabled disabledReason={canSend ? disabledReason : disabledReason}>
          {he.composer.send}
        </Button>
      </div>
    </>
  );
}
