/**
 * apps/web/src/pages/SubscriberDetail.tsx — UX §2.3.
 *
 *   > This screen has one job beyond information: it must be **printable and hand-able to a
 *   > lawyer**.
 *
 * Which is why the certificate is its own component with its own print rules (visual §7), why
 * every timestamp on it is absolute and zone-labelled, and why the raw consent texts are quoted
 * verbatim rather than summarised.
 *
 * The one piece of judgment on this screen is §5.2's rule for a missing record:
 *
 *   > Consent record missing/incomplete → `לא נמצאה תעודת הסכמה מלאה לנרשם הזה.` + `[הסרה מהרשימה]`
 *   > **If proof is missing, the UI's only suggestion is removal — never "send anyway".**
 *
 * So an incomplete proof does not render a half-certificate with gaps. It renders the sentence
 * and the one safe action.
 */
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Machine } from '../lib/bidi.tsx';
import { ProfileCard } from '../components/people/ProfileCard.tsx';
import { Button, ErrorState, Loading, Modal } from '../components/primitives.tsx';
import { ConsentCertificate } from '../components/evidence.tsx';
import { FeedList } from '../components/narration.tsx';
import { ScreenHeader, Section, StatusChip } from '../components/status.tsx';
import { PreferenceHistory } from '../components/preferences/PreferenceHistory.tsx';
import { main as he } from '../i18n/index.ts';
import { formatDate } from '../lib/format.ts';
import { api, type ConsentProofPage, type SubscriberDetail } from '../lib/api.ts';
import { useIsOwner, useMe, useNow, useQuery, useToast } from '../lib/hooks.tsx';

export function SubscriberDetailScreen() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const owner = useIsOwner();   // the consent certificate and removing a person are the owner's
  const now = useNow();
  const toast = useToast();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const detail = useQuery<SubscriberDetail>(id ? `/api/subscribers/${id}` : null);
  const proofPage = useQuery<ConsentProofPage>(id && owner ? `/api/subscribers/${id}/consent-proof` : null);

  if (detail.loading && !detail.data) return <Loading label={he.shell.loading} />;
  if (detail.error) {
    return detail.error.isNotFound
      ? <ErrorState title={he.errors.notFound} />
      : <ErrorState title={he.errors.loadFailed} onRetry={detail.refetch} retryLabel={he.errors.retry} />;
  }
  if (!detail.data) return null;

  const { subscriber, timeline } = detail.data;
  const proof = proofPage.data?.proof ?? detail.data.proof;

  const unsubscribe = async () => {
    setBusy(true);
    try {
      const result = await api<{ kind: string }>(
        `/api/subscribers/${subscriber.id}/unsubscribe`, { method: 'POST' });
      toast(result.kind === 'unsubscribed'
        ? he.subscribers.unsubscribed : he.subscribers.alreadyUnsubscribed);
      setConfirming(false);
      detail.refetch();
      proofPage.refetch();
    } catch { toast(he.errors.saveFailed); } finally { setBusy(false); }
  };

  return (
    <>
      <ScreenHeader
        title={subscriber.email}
        chip={<StatusChip status={subscriber.status} notInvited={Boolean(subscriber.inviteDueAt)} />}
        actions={owner && subscriber.status === 'ACTIVE' ? (
          <Button variant="destructive" onClick={() => setConfirming(true)}>
            {he.subscribers.markUnsubscribedFull}
          </Button>
        ) : undefined}
      />

      {/* Region 1 — the identity line. */}
      <p className="detail-line">
        <Machine value={subscriber.email} />
        {' · '}
        {he.interpolate(he.subscriberDetail.joined, { joined: formatDate(subscriber.createdAt) }).join('')}
        {subscriber.activatedAt ? (
          <>
            {' · '}
            {he.interpolate(he.subscriberDetail.confirmed, {
              confirmed: formatDate(subscriber.activatedAt),
            }).join('')}
          </>
        ) : null}
      </p>

      <ProfileCard key={subscriber.id} detail={detail.data} onChanged={detail.refetch} />

      {/* Region 2 — the evidence object. */}
      {owner ? <Section>
        {proof && proof.complete && proofPage.data ? (
          <ConsentCertificate
            proof={proof}
            tenantName={proofPage.data.tenant.displayName}
            producedAt={proofPage.data.producedAt}
            onPrint={() => window.print()}
            viewerUserId={me.user.id}
          />
        ) : (
          // §5.2: no half-certificate, and no "send anyway".
          <div className="certificate certificate--incomplete">
            <h3 className="certificate__title">{he.subscriberDetail.certificateTitle}</h3>
            <p>{he.subscriberDetail.incomplete}</p>
            {subscriber.status === 'ACTIVE' ? (
              <Button variant="destructive" onClick={() => setConfirming(true)}>
                {he.subscriberDetail.incompleteAction}
              </Button>
            ) : null}
          </div>
        )}
      </Section> : null}

      {/* Region 3 — the timeline, in the SAME sentence forms as the Home feed. */}
      {owner ? <PreferenceHistory subscriberId={id!} /> : null}

      <Section title={he.subscriberDetail.historyTitle}>
        {timeline.length > 0
          ? <FeedList events={timeline} now={now} />
          : <p className="muted">{he.subscriberDetail.historyEmpty}</p>}
      </Section>

      <p className="detail-back">
        <Link to="/subscribers" className="btn btn--text btn--sm">{he.subscribers.title}</Link>
      </p>

      <Modal
        open={confirming}
        title={he.subscribers.confirmUnsubscribeTitle}
        onClose={() => setConfirming(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              {he.subscribers.cancel}
            </Button>
            <Button variant="destructive" loading={busy} data-autofocus onClick={() => void unsubscribe()}>
              {he.subscribers.confirmUnsubscribeAction}
            </Button>
          </>
        )}
      >
        <p>
          {he.interpolate(he.subscribers.confirmUnsubscribeBody, {
            who: <Machine key="who" value={subscriber.email} />,
          }).map((part, i) => <span key={i}>{part as React.ReactNode}</span>)}
        </p>
      </Modal>
    </>
  );
}
