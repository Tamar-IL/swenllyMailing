/** Another tab opened another business. Nothing here can be saved or read any more, so it says that at once, and lets words be copied first. */
import { useState } from 'react';
import { Button, Modal } from '../primitives.tsx';
import { account as ac } from '../../i18n/index.ts';
import { openBusiness } from '../../lib/business.ts';
import { useAuth } from '../../lib/hooks.tsx';

export function BusinessChanged() {
  const { businessChanged } = useAuth();
  const [copying, setCopying] = useState(false);
  if (!businessChanged) return null;
  if (copying) {
    return <div className="offline-bar business-changed" role="status"><span>{ac.changed.title}</span><Button variant="secondary" size="sm" onClick={() => openBusiness()}>{ac.changed.go}</Button></div>;
  }
  return (
    <Modal
      open title={ac.changed.title} onClose={() => setCopying(true)}
      footer={<><Button variant="secondary" onClick={() => setCopying(true)}>{ac.changed.stay}</Button><Button variant="primary" onClick={() => openBusiness()}>{ac.changed.go}</Button></>}
    >
      <p>{ac.changed.body}</p><p>{ac.changed.copyFirst}</p>
    </Modal>
  );
}
