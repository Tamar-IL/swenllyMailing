/**
 * apps/web/src/components/manualAdd.tsx — the one-address add (doc 21 §5.2A / §7.7, decision O1):
 * the same attestation, consent basis and review digest as a file, over a one-row import.
 *
 * Two steps because the server's preview is metered (20 per hour per tenant, AppSec M-3): the
 * owner types an address, we ask the server whether it can be added (it never says WHY an
 * address is blocked beyond the merged R1 sentence), and only then does the permission part
 * appear. When adding is not possible at all (commit off, billing, trial review, no room) the
 * dialog says so up front and never shows the permission part (Critic 71 M-1). A 429 at either step is a stated limit, never a silent failure, and the typed values
 * stay where they are.
 */
import { useRef, useState } from 'react';
import { Button, EmailField, Modal, TextField } from './primitives.tsx';
import { AttestationFields } from './import.tsx';
import { InfoStrip } from './status.tsx';
import { Machine } from '../lib/bidi.tsx';
import { main as he } from '../i18n/index.ts';
import {
  EMPTY_ATTESTATION, addManual, attestationReason, defaultPost, fill, inviteGraceMinutes,
  previewManual, type Attestation, type ManualCause, type ManualAddOutcome, type ManualPreviewOutcome, type Post,
} from '../lib/importFlow.ts';
import type { ImportConfig } from '../lib/api.ts';
import { formatNumber } from '../lib/format.ts';

type Step =
  | { kind: 'enter' }
  | { kind: 'confirm'; email: string; name: string | null; digest: string }
  /** Refused up front (or by the commit's 409 backstop): no attestation, no save step, only the reason. */
  | { kind: 'unavailable'; text: string }
  | { kind: 'done'; message: string };

export type ManualAddViewProps = {
  step: Step;
  email: string; onEmail: (v: string) => void;
  name: string; onName: (v: string) => void;
  attestation: Attestation; onAttestation: (a: Attestation) => void;
  busy: boolean;
  /** An inline sentence: invalid address, not addable, stale digest, rate limit, network. */
  notice: { tone: 'error' | 'warn'; text: string } | null;
  limited: boolean;
  onCheck: () => void;
  onAdd: () => void;
  onBack: () => void;
  onClose: () => void;
  fullDeclaration: string;
};

/** Presentational: rendered by the tests in every state without a fetch. */
export function ManualAddView(p: ManualAddViewProps) {
  const { step } = p;
  if (step.kind === 'done') {
    return (
      <>
        <div role="status"><p>{step.message}</p></div>
        <div className="import-manual__footer"><Button variant="primary" onClick={p.onClose}>{he.imports.manualClose}</Button></div>
      </>
    );
  }
  if (step.kind === 'unavailable') {
    return (
      <>
        <div className="import-manual">
          <InfoStrip tone="warn"><p role="alert">{step.text}</p></InfoStrip>
        </div>
        <div className="import-manual__footer"><Button variant="primary" onClick={p.onClose}>{he.imports.manualClose}</Button></div>
      </>
    );
  }
  const reason = step.kind === 'confirm' ? attestationReason(p.attestation) : null;
  return (
    <>
      <div className="import-manual">
        {step.kind === 'enter' ? (
          <>
            <EmailField
              label={he.imports.manualEmail} value={p.email} data-autofocus
              onChange={(e) => p.onEmail(e.currentTarget.value)}
              error={p.notice?.tone === 'error' ? p.notice.text : null}
            />
            <TextField label={he.imports.manualName} value={p.name} onChange={(e) => p.onName(e.currentTarget.value)} />
          </>
        ) : (
          <>
            <p className="import-manual__who">{he.imports.manualConfirmEmail} <Machine value={step.email} /></p>
            <AttestationFields
              attestation={p.attestation} onChange={p.onAttestation} fullDeclaration={p.fullDeclaration}
            />
          </>
        )}
        {p.notice && (step.kind === 'confirm' || p.notice.tone === 'warn') ? (
          <InfoStrip tone="warn"><p role="alert">{p.notice.text}</p></InfoStrip>
        ) : null}
      </div>
      <div className="import-manual__footer">
        {step.kind === 'confirm' ? <Button variant="quiet" onClick={p.onBack}>{he.imports.manualBack}</Button> : null}
        <Button variant="secondary" onClick={p.onClose}>{he.imports.cancel}</Button>
        {step.kind === 'enter' ? (
          p.limited || p.email.trim() === ''
            ? <Button variant="primary" disabled disabledReason={p.limited ? he.imports.manualLimitedShort : he.imports.manualEmail}>{he.imports.manualCheck}</Button>
            : <Button variant="primary" loading={p.busy} onClick={p.onCheck}>{p.busy ? he.imports.manualChecking : he.imports.manualCheck}</Button>
        ) : reason ? (
          <Button variant="primary" disabled disabledReason={reason}>{he.imports.manualAdd}</Button>
        ) : (
          <Button variant="primary" loading={p.busy} onClick={p.onAdd}>
            {p.busy ? he.imports.manualAdding : he.imports.manualAdd}
          </Button>
        )}
      </div>
    </>
  );
}

/**
 * The whole sentence for a refused manual add, preview or 409 alike. Nothing is kept when it is refused, so it says the
 * address was not added and what unblocks it, and never that anything was saved or that invitations will go out.
 */
export const manualRefusalText = (cause: ManualCause, detail: Record<string, unknown>): string => {
  if (cause === 'capacity') {
    const cap = detail['planLimit'] ?? detail['ceiling'];
    const room = typeof cap === 'number' ? fill(he.imports.manualOverCapacity, { cap: formatNumber(cap) }) : he.imports.manualOverCapacityNoNumbers;
    return `${he.imports.manualNotAdded} ${room} ${he.imports.manualOverCapacityUpgrade}`;
  }
  return `${he.imports.manualNotAdded} ${he.imports.manualUnavailable[cause] ?? he.imports.manualUnavailable['other']!}`;
};

export const manualNotice = (o: ManualPreviewOutcome | ManualAddOutcome): { tone: 'error' | 'warn'; text: string } | null => {
  switch (o.kind) {
    case 'invalid': return { tone: 'error', text: he.imports.manualInvalid };
    case 'not_addable': return { tone: 'warn', text: o.text || he.imports.manualNotAddable };
    case 'rate_limited': return { tone: 'warn', text: fill(he.imports.manualRateLimited, { n: o.perHour ?? 20 }) };
    case 'review_changed': return { tone: 'warn', text: he.imports.manualReviewChanged };
    case 'refused': return { tone: 'warn', text: manualRefusalText(o.cause, o.detail) };
    case 'failed': return { tone: 'warn', text: o.message };
    default: return null;
  }
};

export function ManualAddDialog({
  open, onClose, config, post = defaultPost, onAdded,
}: { open: boolean; onClose: () => void; config: ImportConfig | null; post?: Post; onAdded?: () => void }) {
  const [step, setStep] = useState<Step>({ kind: 'enter' });
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [attestation, setAttestation] = useState<Attestation>(EMPTY_ATTESTATION);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'error' | 'warn'; text: string } | null>(null);
  const [limited, setLimited] = useState(false);
  // The flag is known from the config, so with commit off the dialog opens on the refusal itself: no preview call is spent.
  const flagOff = config ? !config.commitEnabled : false;
  const inFlight = useRef(false);

  const close = () => {
    setStep({ kind: 'enter' }); setEmail(''); setName(''); setAttestation(EMPTY_ATTESTATION);
    setNotice(null); setLimited(false); onClose();
  };

  const check = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setNotice(null);
    const out = await previewManual(post, { email, name });
    inFlight.current = false;
    setBusy(false);
    if (out.kind === 'ok') { setStep({ kind: 'confirm', email: out.email, name: out.name, digest: out.digest }); return; }
    if (out.kind === 'refused') { setStep({ kind: 'unavailable', text: manualRefusalText(out.cause, out.detail) }); return; }
    if (out.kind === 'rate_limited') setLimited(true);
    setNotice(manualNotice(out));
  };

  const add = async () => {
    if (step.kind !== 'confirm' || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setNotice(null);
    const out = await addManual(post, { email: step.email, name: step.name, digest: step.digest, attestation });
    inFlight.current = false;
    setBusy(false);
    if (out.kind === 'added') {
      setStep({ kind: 'done', message: `${he.imports.manualAdded} ${inviteGraceMinutes(config) === 1 ? he.imports.manualAddedGraceOne : fill(he.imports.manualAddedGrace, { n: inviteGraceMinutes(config) })}` });
      onAdded?.();
    } else if (out.kind === 'refused') {
      // The server rolls a refused manual add back: nothing was kept. Leave the attestation behind and say why.
      setStep({ kind: 'unavailable', text: manualRefusalText(out.cause, out.detail) });
    } else {
      if (out.kind === 'rate_limited') setLimited(true);
      setNotice(manualNotice(out));
    }
  };

  const shown: Step = flagOff && step.kind === 'enter'
    ? { kind: 'unavailable', text: manualRefusalText('flag_off', {}) }
    : step;
  return (
    <Modal open={open} title={he.imports.manualTitle} onClose={close} footer={null}>
      <ManualAddView
        step={shown} email={email} onEmail={(v) => { setEmail(v); setNotice(null); }} name={name} onName={setName}
        attestation={attestation} onAttestation={setAttestation} busy={busy} notice={notice}
        limited={limited} onCheck={() => void check()} onAdd={() => void add()}
        onBack={() => { setStep({ kind: 'enter' }); setNotice(null); }} onClose={close}
        fullDeclaration={config?.attestationText ?? ''}
      />
    </Modal>
  );
}
