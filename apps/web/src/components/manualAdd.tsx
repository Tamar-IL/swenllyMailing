/**
 * apps/web/src/components/manualAdd.tsx — the one-address add (doc 21 §5.2A / §7.7, decision O1):
 * the same attestation, consent basis and review digest as a file, over a one-row import.
 *
 * Two steps because the server's preview is metered (20 per hour per tenant, AppSec M-3): the
 * owner types an address, we ask the server whether it can be added (it never says WHY an
 * address is blocked beyond the merged R1 sentence), and only then does the permission part
 * appear. A 429 at either step is a stated limit, never a silent failure, and the typed values
 * stay where they are.
 */
import { useRef, useState } from 'react';
import { Button, EmailField, Modal, TextField } from './primitives.tsx';
import { AttestationFields } from './import.tsx';
import { InfoStrip } from './status.tsx';
import { Machine } from '../lib/bidi.tsx';
import * as he from '../i18n/he.ts';
import {
  EMPTY_ATTESTATION, addManual, attestationReason, defaultPost, fill, heldText, inviteGraceMinutes,
  previewManual, type Attestation, type HeldCause, type ManualAddOutcome, type ManualPreviewOutcome, type Post,
} from '../lib/importFlow.ts';
import type { ImportConfig } from '../lib/api.ts';
import { formatNumber } from '../lib/format.ts';

type Step =
  | { kind: 'enter' }
  | { kind: 'confirm'; email: string; name: string | null; digest: string }
  | { kind: 'done'; message: string };

export type ManualAddViewProps = {
  step: Step;
  email: string; onEmail: (v: string) => void;
  name: string; onName: (v: string) => void;
  attestation: Attestation; onAttestation: (a: Attestation) => void;
  busy: boolean;
  /** An inline sentence: invalid address, not addable, stale digest, rate limit, network. */
  notice: { tone: 'error' | 'warn'; text: string } | null;
  held: boolean;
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
          <Button variant="primary" disabled disabledReason={reason}>{p.held ? he.imports.manualSave : he.imports.manualAdd}</Button>
        ) : (
          <Button variant="primary" loading={p.busy} onClick={p.onAdd}>
            {p.busy ? he.imports.manualAdding : (p.held ? he.imports.manualSave : he.imports.manualAdd)}
          </Button>
        )}
      </div>
    </>
  );
}

/** The reason a manual add was refused. One address is never \"a file of 1\", so capacity has its own wording. */
const manualReason = (cause: HeldCause, detail: Record<string, unknown>): string => {
  if (cause !== 'capacity') return heldText(cause, detail, 1);
  const cap = detail['planLimit'] ?? detail['ceiling'];
  return typeof cap === 'number'
    ? fill(he.imports.manualOverCapacity, { cap: formatNumber(cap) })
    : he.imports.manualOverCapacityNoNumbers;
};

export const manualNotice = (o: ManualPreviewOutcome | ManualAddOutcome): { tone: 'error' | 'warn'; text: string } | null => {
  switch (o.kind) {
    case 'invalid': return { tone: 'error', text: he.imports.manualInvalid };
    case 'not_addable': return { tone: 'warn', text: o.text || he.imports.manualNotAddable };
    case 'rate_limited': return { tone: 'warn', text: fill(he.imports.manualRateLimited, { n: o.perHour ?? 20 }) };
    case 'review_changed': return { tone: 'warn', text: he.imports.manualReviewChanged };
    case 'saved_held': return { tone: 'warn', text: `${he.imports.manualNotAdded} ${manualReason(o.cause, o.detail)}` };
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
  const held = config ? !config.commitEnabled : false;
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
      setStep({ kind: 'done', message: `${he.imports.manualAdded} ${fill(he.imports.manualAddedGrace, { n: inviteGraceMinutes(config) })}` });
      onAdded?.();
    } else if (out.kind === 'saved_held') {
      // The server rolls a refused manual add back: nothing was saved. Say so, with the reason,
      // and stay on this step so the owner can retry.
      setNotice(manualNotice(out));
    } else {
      if (out.kind === 'rate_limited') setLimited(true);
      setNotice(manualNotice(out));
    }
  };

  return (
    <Modal open={open} title={he.imports.manualTitle} onClose={close} footer={null}>
      <ManualAddView
        step={step} email={email} onEmail={(v) => { setEmail(v); setNotice(null); }} name={name} onName={setName}
        attestation={attestation} onAttestation={setAttestation} busy={busy} notice={notice}
        held={held} limited={limited} onCheck={() => void check()} onAdd={() => void add()}
        onBack={() => { setStep({ kind: 'enter' }); setNotice(null); }} onClose={close}
        fullDeclaration={config?.attestationText ?? ''}
      />
    </Modal>
  );
}
