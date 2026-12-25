/**
 * apps/web/src/components/saveAsTemplate.tsx — "שמירה כתבנית" from the composer (doc 21 §9.2).
 *
 * A template is text only (decision P2-2), so a draft's file blocks are REMOVED from the copy
 * that becomes the template, and the owner is told exactly what was removed, before they save
 * (so the notice can change their mind) and again once it is done. The draft itself is never
 * touched. If a block cannot be removed cleanly the save is not attempted: nothing is dropped
 * silently and nothing is half-removed.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Modal, TextField } from './primitives.tsx';
import { InfoStrip } from './status.tsx';
import { RefusalStrip, templateRefusal, type TemplateRefusal } from './templateParts.tsx';
import { main as he } from '../i18n/index.ts';
import { api, type EmailDesign, type TemplateSaved } from '../lib/api.ts';
import { reusableDesign } from '../lib/design.ts';
import { designer as heD } from '../i18n/index.ts';
import { describeRemoved, removeFileBlocks } from '../lib/ft2.ts';
import { useToast } from '../lib/hooks.tsx';
import { ScreenLink } from './refused.tsx';

type Done = { id: string; name: string; warnings: number };

export function SaveAsTemplateDialog({
  open, subject, body, design = null, onClose,
}: {
  open: boolean; subject: string; body: string;
  /** Set for a designed message: the blocks are kept, not the derived words. */
  design?: EmailDesign | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [refusal, setRefusal] = useState<TemplateRefusal | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  const [removedText, setRemovedText] = useState<string | null>(null);
  const inFlight = useRef(false);

  useEffect(() => { if (open) { setName(''); setRefusal(null); setDone(null); setRemovedText(null); } }, [open]);

  // What the template will hold: the draft minus its file blocks.
  const stripped = useMemo(() => {
    const b = removeFileBlocks(body);
    const s = removeFileBlocks(subject);
    return { body: b, subject: s, removed: [...b.removed, ...s.removed], clean: b.clean && s.clean };
  }, [subject, body]);
  const reusable = useMemo(() => (design ? reusableDesign(design) : null), [design]);
  const noticeText = reusable
    ? ([reusable.files > 0 ? heD.templates.droppedFiles : '', reusable.conditions > 0 ? heD.templates.droppedConditions : ''].filter(Boolean).join(' ') || null)
    : stripped.removed.length > 0
      ? he.interpolate(he.tmpl.removedNotice, { what: describeRemoved(stripped.removed) }).join('') : null;
  const empty = stripped.subject.text.trim() === '' || (reusable ? reusable.design === null : stripped.body.text.trim() === '');

  const save = async (replaceId?: string) => {
    if (inFlight.current) return;
    if (!stripped.clean) { setRefusal({ code: null, text: he.tmpl.stripFailed, blocking: [], existingId: null }); return; }
    inFlight.current = true; setBusy(true); setRefusal(null);
    try {
      const content = reusable
        ? { name, subject: stripped.subject.text, design: reusable.design }
        : { name, subject: stripped.subject.text, bodyText: stripped.body.text };
      const out = replaceId
        ? await api<TemplateSaved>(`/api/templates/${replaceId}`, { method: 'PATCH', body: content })
        : await api<TemplateSaved>('/api/templates', { method: 'POST', body: content });
      setRemovedText(noticeText);
      setDone({ id: out.template.id, name: out.template.name, warnings: out.warnings.length });
      toast(he.interpolate(replaceId ? he.tmpl.replaced : he.tmpl.saved, { name: out.template.name }).join(''));
    } catch (err) { setRefusal(templateRefusal(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <Modal
      open={open} title={he.tmpl.saveAsTitle} onClose={onClose}
      footer={done ? (
        <Button variant="primary" onClick={onClose}>{he.testSend.close}</Button>
      ) : (
        <>
          <Button variant="secondary" onClick={onClose}>{he.tmpl.cancel}</Button>
          {empty
            ? <Button variant="primary" disabled disabledReason={he.tmpl.saveAsNothing}>{he.tmpl.saveAsConfirm}</Button>
            : <Button variant="primary" loading={busy} onClick={() => void save()}>{he.tmpl.saveAsConfirm}</Button>}
        </>
      )}
    >
      {done ? (
        <>
          <p role="status">
            {he.interpolate(done.warnings > 0 ? he.tmpl.savedWarnings : he.tmpl.saved, { name: done.name, n: done.warnings }).join('')}
          </p>
          {removedText ? <InfoStrip><p role="status">{removedText}</p></InfoStrip> : null}
          <p><ScreenLink to={`/broadcasts/templates/${done.id}`}>{he.tmpl.edit}</ScreenLink></p>
        </>
      ) : (
        <form className="mini-form" onSubmit={(e) => { e.preventDefault(); if (!empty) void save(); }}>
          <TextField
            label={he.tmpl.nameLabel} value={name} data-autofocus
            onChange={(e) => { setName(e.currentTarget.value); setRefusal(null); }}
          />
          <p className="footnote">{he.tmpl.saveAsExplain}</p>
          {noticeText ? <InfoStrip tone="warn"><p role="status">{noticeText}</p></InfoStrip> : null}
          {refusal ? (
            <>
              <RefusalStrip refusal={refusal} />
              {refusal.code === 'template_name_taken' ? (
                <div className="strip-actions">
                  {refusal.existingId
                    ? <Button variant="destructive" loading={busy} onClick={() => void save(refusal.existingId!)}>{he.tmpl.nameTakenReplace}</Button>
                    : null}
                  <Button variant="secondary" onClick={() => setRefusal(null)}>{he.tmpl.nameTakenOther}</Button>
                </div>
              ) : null}
            </>
          ) : null}
        </form>
      )}
    </Modal>
  );
}
