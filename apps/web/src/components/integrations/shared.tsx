/** apps/web/src/components/integrations/shared.tsx — what the three Integrations screens have in common. */
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button, CopyButton, EmptyState, Modal } from '../primitives.tsx';
import { InfoStrip, ScreenHeader, Section } from '../status.tsx';
import { Subnav } from '../subnav.tsx';
import { Machine } from '../../lib/bidi.tsx';
import { useMe } from '../../lib/hooks.tsx';
import { integrations as t } from '../../i18n/index.ts';

export function IntegrationsHeader({ actions }: { actions?: ReactNode }) {
  return (
    <>
      <ScreenHeader title={t.nav.title} actions={actions} />
      <Subnav items={[
        { to: '/integrations', label: t.nav.keys }, { to: '/integrations/webhooks', label: t.nav.webhooks }, { to: '/integrations/api-docs', label: t.nav.docs },
      ]} />
    </>
  );
}

/** Only the owner may see or change any of this; the server refuses anyone else. Nothing below asks it for them. */
export function OwnerOnly({ children }: { children: ReactNode }) {
  if (useMe().user.role === 'owner') return <>{children}</>;
  return <><IntegrationsHeader /><EmptyState title={t.common.ownerOnly} body={t.common.ownerOnlyBody} /></>;
}

/** On a phone the bottom bar has no room for Integrations, so Settings leads here. */
export function IntegrationsSettingsSection() {
  if (useMe().user.role !== 'owner') return null;
  return (
    <Section title={t.settingsLink.title} description={t.settingsLink.body}>
      <Link to="/integrations" className="btn btn--secondary btn--md">{t.settingsLink.go}</Link>
    </Section>
  );
}

type Words = { title: string; body: string; label: string; copy: string; copied: string; done: string; sure: string; warn?: string };
/** A key or a secret, once. Closing before copying asks one more time, because there is no second look. */
export function SecretOnce({ secret, words, onClose }: { secret: string | null; words: Words; onClose: () => void }) {
  const [copied, setCopied] = useState(false), [asked, setAsked] = useState(false);
  useEffect(() => { if (secret !== null) { setCopied(false); setAsked(false); } }, [secret]);
  // Selecting it by hand and copying counts as well.
  const leave = () => { if (copied || asked) onClose(); else setAsked(true); };
  return (
    <Modal open={secret !== null} title={words.title} onClose={leave} width={640} footer={<Button variant="primary" onClick={leave}>{words.done}</Button>}>
      <p>{words.body}</p>
      <p className="field__label" id="secret-once">{words.label}</p>
      <div className="secret-once" role="group" aria-labelledby="secret-once" onCopy={() => setCopied(true)}>
        <code dir="ltr" className="secret-once__value">{secret}</code>
        <span onClick={() => setCopied(true)}><CopyButton value={secret ?? ''} label={words.copy} toastMessage={words.copied} size={44} /></span>
      </div>
      {words.warn ? <p className="footnote">{words.warn}</p> : null}
      {asked && !copied ? <div role="alert"><InfoStrip tone="warn"><p>{words.sure}</p></InfoStrip></div> : null}
    </Modal>
  );
}

/** Code to copy: read left to right, scrolled sideways inside its own box, never the page. */
export function CodeBlock({ code, label, copyLabel, copied }: { code: string; label: string; copyLabel: string; copied: string }) {
  return (
    <div className="code-block">
      <pre dir="ltr" tabIndex={0} role="group" aria-label={label}><code>{code}</code></pre>
      <CopyButton value={code} label={copyLabel} toastMessage={copied} size={44} />
    </div>
  );
}

/** Word, shape and colour: the shape alone is enough to tell them apart. */
export function StateMark({ tone, children }: { tone: 'good' | 'warn' | 'off'; children: ReactNode }) {
  return <span className={`state-mark state-mark--${tone}`}><span aria-hidden className="state-mark__shape" />{children}</span>;
}
export const Address = ({ url }: { url: string }) => <Machine value={url} className="hook__url" />;
