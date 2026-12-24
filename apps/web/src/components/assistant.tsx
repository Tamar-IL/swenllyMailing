/**
 * apps/web/src/components/assistant.tsx — the assistant's surfaces (FT-2 Phase 5, doc 21 §4/§5/§12,
 * visual 23 §2/§4/§15): the floating pill, the desktop panel / mobile sheet, the log and its messages, and the
 * composer. State lives in `lib/assistant.tsx`; this file only renders it.
 *
 * Voices (doc 21 §0): the assistant's text is a plain paragraph with no box; the app's views are the
 * bordered `מהמערכת` cards. Nothing in here is `aria-live="assertive"` or `role="alert"`: an assertive
 * announcement would cut the owner off mid-typing (doc 23 §15.7).
 */
import { createPortal } from 'react-dom';
import { currentLang, dirOf } from '../i18n/lang.ts';
import {
  useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode,
} from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button, Modal, useModalOpen } from './primitives.tsx';
import { CardFor } from './assistantCards.tsx';
import { IconAssistant, IconInfo, IconKebab, LintWarnGlyph } from './icons.tsx';
import { ManualSetupButton } from './setup.tsx';
import { helperText, useAssistant, type AssistantValue, type NoteKind } from '../lib/assistant.tsx';
import { type LogItem, type RowAction, type RowSpec } from '../lib/assistantLog.ts';
import { plural } from '../lib/format.ts';
import { IsolatedAddresses } from '../lib/bidi.tsx';
import { assistantWords } from '../i18n/index.ts';
const a = assistantWords.a;

// ---------------------------------------------------------------------------------------------
// environment hooks
// ---------------------------------------------------------------------------------------------

/** < 768px: the panel becomes a modal sheet and Enter becomes a newline (doc 21 §4.2/§4.3). */
export function useIsMobile(): boolean {
  const query = '(max-width: 767px)';
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
  const [mobile, setMobile] = useState(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const m = window.matchMedia(query);
    const on = () => setMobile(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return mobile;
}

// ---------------------------------------------------------------------------------------------
// messages
// ---------------------------------------------------------------------------------------------

function Paragraphs({ text }: { text: string }) {
  const parts = text.split(/\n+/).filter((p) => p.trim() !== '');
  return <>{parts.map((p, i) => <p key={i} className="msg__text"><IsolatedAddresses text={p} /></p>)}</>;
}

function RowView({ row, active, onAction }: { row: RowSpec; active: boolean; onAction: (a: RowAction) => void }) {
  const labels: Record<RowAction, string> = {
    retry: a.err.retry, newConversation: a.panel.newConversation, signIn: a.err.signInAgain, goManual: a.note.goManual,
  };
  return (
    <div className={`assistant-row${row.tone === 'error' ? ' assistant-row--error' : ''}`} role="status">
      {row.tone === 'error' ? <LintWarnGlyph size={14} /> : null}
      <span>{row.text}</span>
      {row.note ? <span className="assistant-row__note">{row.note}</span> : null}
      {/* A button on an old row would act on the wrong thing: only the last row is live. */}
      {active ? row.actions?.map((act) => (
        <Button key={act} variant="secondary" size="sm" className="assistant-row__btn" onClick={() => onAction(act)}>{labels[act]}</Button>
      )) : null}
    </div>
  );
}

function ItemView({ item, active, onAction }: { item: LogItem; active: boolean; onAction: (a: RowAction) => void }) {
  switch (item.type) {
    case 'owner':
      return (
        <div className="msg msg--owner">
          <span className="visually-hidden">{a.prefix.owner}</span>
          <span className="msg__label" aria-hidden="true">{a.labels.owner}</span>
          <p className="msg__text">{item.text}</p>
        </div>
      );
    case 'withheld': {
      // The server kept NO text (only a count), so none is rendered; `removedLines` of 0/missing is omitted, never "0 שורות".
      const n = Number.isFinite(item.removedLines) ? Math.floor(item.removedLines) : 0;
      return (
        <div className="msg msg--withheld">
          <span className="visually-hidden">{a.prefix.owner}</span>
          <span className="msg__label" aria-hidden="true">{a.labels.owner}</span>
          <p className="msg__text">
            <IconInfo size={14} />
            <span>
              {a.withheld.line}
              {n > 0 ? <span className="msg__withheld-count">{plural(n, a.withheld.count)}</span> : null}
            </span>
          </p>
        </div>
      );
    }
    case 'assistant':
      return (
        <div className="msg msg--assistant">
          <span className="visually-hidden">{a.prefix.assistant}</span>
          <span className="msg__label" aria-hidden="true">{a.labels.assistant}</span>
          <Paragraphs text={item.text} />
        </div>
      );
    case 'card': case 'notice':
      return (
        <div className="msg msg--card">
          <span className="visually-hidden">{a.prefix.card}</span>
          <CardFor item={item} />
        </div>
      );
    case 'row': return <RowView row={item.row} active={active} onAction={onAction} />;
    case 'divider': return <div className="sysline" role="status"><span>{item.text}</span></div>;
  }
}

// ---------------------------------------------------------------------------------------------
// the log
// ---------------------------------------------------------------------------------------------

export function QuickReplies({ labels, onPick }: { labels: readonly string[]; onPick: (label: string) => void }) {
  return (
    <div className="qr">
      {labels.map((l) => <button key={l} type="button" className="qr__chip" onClick={() => onPick(l)}>{l}</button>)}
    </div>
  );
}

export function ThinkingRow({ as }: { as: AssistantValue }) {
  const { turn, slow, cancel } = as;
  if (!turn) return null;
  return (
    <div className="assistant-row assistant-row--thinking">
      <span role="status">{a.thinking}</span>
      <span className="ellipsis" aria-hidden="true"><i /><i /><i /></span>
      {slow ? (
        <>
          <span role="status">{turn.cancelling ? a.stopping : a.slow}</span>
          {!turn.cancelling ? <Button variant="quiet" size="sm" onClick={cancel}>{a.stop}</Button> : null}
        </>
      ) : null}
    </div>
  );
}

export function AssistantLog({ lead, scroll = true }: { lead?: ReactNode; scroll?: boolean }) {
  const as = useAssistant();
  const { items, convState, unanswered, restartedEmpty, retry, signInAgain, sendText } = as;
  const logRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [, bump] = useState(0);

  useEffect(() => {
    if (!scroll || !stick.current) return;
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [items.length, as.turn, scroll]);

  const onAction = (act: RowAction) => {
    if (act === 'retry') retry();
    else if (act === 'signIn') signInAgain();
    // The confirm lives in the panel; the log asks for it through a window event so it stays presentational.
    else if (act === 'newConversation') window.dispatchEvent(new CustomEvent('assistant:new-conversation'));
  };

  const lastIndex = items.length - 1;
  const empty = items.length === 0 && convState === 'ready' && !as.turn;
  return (
    <div
      ref={logRef} className="assistant-log" role="log" aria-live="polite" aria-relevant="additions" aria-label={a.panel.logLabel}
      onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48; bump((n) => n + 1); }}
    >
      {lead}
      {convState === 'loading' ? <p className="assistant-row">{a.panel.loading}</p> : null}
      {convState === 'error' ? (
        <div className="assistant-row assistant-row--error" role="status">
          <LintWarnGlyph size={14} /><span>{a.panel.loadFailed}</span>
          <Button variant="secondary" size="sm" onClick={() => void as.reloadConversation()}>{a.panel.retry}</Button>
          <ManualSetupButton />
        </div>
      ) : null}
      {items.map((item, i) => <ItemView key={item.id} item={item} active={i === lastIndex && !as.turn} onAction={onAction} />)}
      {restartedEmpty && !lead ? (
        <p className="assistant-row assistant-row--plain">{a.restarted.divider}. {a.restarted.note}</p>
      ) : null}
      {empty && !restartedEmpty && !lead ? (
        <div className="assistant-empty">
          <p>{a.empty.text}</p>
          <QuickReplies labels={a.empty.chips} onPick={as.offerText} />
        </div>
      ) : null}
      {unanswered ? (
        <div className="assistant-row assistant-row--error" role="status">
          <LintWarnGlyph size={14} /><span>{a.err.unanswered}</span>
          <Button variant="secondary" size="sm" onClick={retry}>{a.err.retry}</Button>
        </div>
      ) : null}
      <ThinkingRow as={as} />
      <div ref={endRef} />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// notes (sticky, between header and log)
// ---------------------------------------------------------------------------------------------

export function AssistantNote({ kind }: { kind: NoteKind }) {
  const text = kind === 'down' ? a.note.down : kind === 'capUpgrade' ? a.note.capUpgrade : kind === 'capTop' ? a.note.capTop : a.note.capPlatform;
  return (
    <div className="assistant-note">
      <IconInfo size={16} />
      <div>
        <p>{text}</p>
        {kind === 'down' ? <ManualSetupButton /> : null}
        {kind === 'capUpgrade' ? <Link to="/settings/plan" className="btn btn--secondary btn--sm">{a.note.plans}</Link> : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// the composer
// ---------------------------------------------------------------------------------------------

export function AssistantComposer({ large = false }: { large?: boolean }) {
  const as = useAssistant();
  const { draft, setDraft, send, sending, turn, over, length, max, note, killed, inputRef } = as;
  const mobile = useIsMobile();
  const ids = { helper: useId(), count: useId(), error: useId(), disclosure: useId() };
  const disabledInput = note !== null;
  // Nothing is sent to the outside service before this was on screen: it opens with the first use of a conversation and stays
  // until the owner has sent something in it. The same words are always behind "what does the assistant see".
  const [used, setUsed] = useState(false);
  const disclose = !as.ownerWrote && as.convState !== 'loading' && (used || draft !== '');
  const near = length >= Math.ceil(max * 0.9);
  const state: 'quiet' | 'near' | 'over' = over ? 'over' : near ? 'near' : 'quiet';
  const left = max - length;
  const counter = state === 'over'
    ? plural(Math.max(1, length - max), a.count.over)
    : state === 'near' ? plural(left, a.count.left) : null;
  const canSend = !disabledInput && as.convState !== 'loading' && !turn && !sending && draft.trim() !== '' && !over;

  // A hidden polite status that changes only when the STATE changes, never per keystroke (doc 23 §15.4).
  const [announce, setAnnounce] = useState('');
  const prev = useRef<'quiet' | 'near' | 'over'>('quiet');
  useEffect(() => {
    if (prev.current === state) return;
    prev.current = state;
    setAnnounce(state === 'over' ? a.count.tooLong : state === 'near' ? (counter ?? '') : '');
  }, [state, counter]);

  if (killed) {
    return (
      <div className="assistant-footer">
        <p className="assistant-row">{a.note.killed}</p>
      </div>
    );
  }

  const helper = helperText(as.helper) ?? (turn?.adopted ? a.busy.elsewhere : null) ?? a.input.helper;
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Desktop: Enter sends, Shift+Enter is a newline. Mobile: Enter is a newline (soft keyboards, doc 21 §4.3).
    if (e.key === 'Enter' && !e.shiftKey && !mobile && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend) void send();
    }
  };
  const describedBy = [disclose ? ids.disclosure : null, ids.helper, counter ? ids.count : null, over ? ids.error : null].filter(Boolean).join(' ');
  return (
    <form className={`assistant-footer${large ? ' assistant-footer--large' : ''}`} onSubmit={(e) => { e.preventDefault(); if (canSend) { inputRef.current?.focus(); void send(); } }}>
      {disclose ? (
        <div className="assistant-disclosure" id={ids.disclosure}>
          <p>{a.start.lines[1]}</p><p>{a.start.hidden}</p><p>{a.start.lines[2]}</p>
        </div>
      ) : null}
      <div className="assistant-input">
        <textarea
          ref={inputRef} dir="auto" rows={1} value={draft} disabled={disabledInput}
          aria-label={a.input.label} aria-invalid={over || undefined} aria-describedby={describedBy}
          placeholder={disabledInput ? a.input.unavailable : a.input.placeholder}
          onFocus={() => setUsed(true)} onChange={(e) => setDraft(e.currentTarget.value)} onKeyDown={onKey}
        />
        <button type="submit" className="btn btn--primary btn--md" disabled={!canSend} aria-describedby={over ? ids.error : undefined}>
          {sending ? a.input.sending : a.input.send}
        </button>
      </div>
      {over ? (
        <p id={ids.error} className="field__error assistant-error"><LintWarnGlyph size={14} />{a.count.tooLong}</p>
      ) : null}
      <div className="assistant-meta">
        <p id={ids.helper} className="assistant-helper">{helper}</p>
        {counter ? <p id={ids.count} className={`assistant-count${state === 'over' ? ' assistant-count--over' : ''}`}>{counter}</p> : null}
      </div>
      <span className="visually-hidden" role="status">{announce}</span>
    </form>
  );
}

// ---------------------------------------------------------------------------------------------
// privacy note
// ---------------------------------------------------------------------------------------------

export function PrivacyNote({ onClose }: { onClose: () => void }) {
  return (
    <div className="assistant-privacy" id="assistant-privacy">
      <p className="assistant-privacy__lead">{a.privacy.seesTitle}</p>
      <p>{a.privacy.sees1}</p><p>{a.privacy.sees2}</p><p>{a.privacy.sees3}</p>
      <p className="assistant-privacy__lead">{a.privacy.whoTitle}</p>
      <p>{a.privacy.who1}</p><p>{a.privacy.who2}</p>
      <Button variant="quiet" size="sm" onClick={onClose}>{a.panel.close}</Button>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// the dock: pill + panel (desktop) / sheet (mobile)
// ---------------------------------------------------------------------------------------------

export function AssistantSkipLink() {
  const as = useAssistant();
  if (!as.bubbleVisible) return null;
  return (
    <a className="skip-link" href="#assistant-pill" onClick={(e) => { e.preventDefault(); as.openPanel(); }}>{a.skipLink}</a>
  );
}

export function NewConversationConfirm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const as = useAssistant();
  const [busy, setBusy] = useState(false);
  const t = a.newConversationConfirm;
  return (
    <Modal
      open={open} title={t.title} onClose={onClose}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>{t.cancel}</Button>
          <Button
            variant="primary" loading={busy}
            onClick={async () => { setBusy(true); await as.newConversation(); setBusy(false); onClose(); }}
          >{t.confirm}</Button>
        </>
      )}
    >
      <p>{t.body}</p>
    </Modal>
  );
}

export function AssistantDock() {
  const as = useAssistant();
  const { pathname } = useLocation();
  const mobile = useIsMobile();
  const modal = useModalOpen();   // the pill is hidden while a dialog is open: the dialog keeps the focus (doc 21 §4.1)
  const pill = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [privacy, setPrivacy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const panelId = 'assistant-panel';

  const close = () => { as.closePanel(); setMenu(false); setPrivacy(false); setTimeout(() => pill.current?.focus(), 0); };

  // Esc closes (desktop and sheet) and returns focus to the pill; a menu or the confirm closes first.
  useEffect(() => {
    if (!as.open) return undefined;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || confirm || document.querySelector('.modal-backdrop')) return;
      e.preventDefault();
      if (menu) { setMenu(false); return; }
      close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [as.open, menu, confirm]);

  const [headerSlot, setHeaderSlot] = useState<Element | null>(null);
  useEffect(() => { setHeaderSlot(document.querySelector('.app-header__account')); }, [pathname]);

  useEffect(() => {
    const on = () => setConfirm(true);
    window.addEventListener('assistant:new-conversation', on);
    return () => window.removeEventListener('assistant:new-conversation', on);
  }, []);

  // The sheet is modal: everything behind it is inert, and Tab wraps inside it.
  useEffect(() => {
    if (!as.open || !mobile) return undefined;
    const sheet = panelRef.current; const parent = sheet?.parentElement;
    if (!sheet || !parent) return undefined;
    const others = Array.from(parent.children).filter((c) => c !== sheet && !c.classList.contains('modal-backdrop') && !c.classList.contains('toast-region'));
    // (the toast host stays live: a toast fired while the sheet is open must still be announced, review 89 m9)
    others.forEach((c) => c.setAttribute('inert', ''));
    return () => others.forEach((c) => c.removeAttribute('inert'));
  }, [as.open, mobile]);

  // The button lives in the header, at every size: a floating one covered whatever a screen put under it (a save bar, a row's
  // menu, a dialog's buttons). A screen without that header keeps it floating.
  const inHeader = headerSlot;

  if (!as.bubbleVisible || pathname === '/start') return null;

  const pillButton = (
    <button
      ref={pill} id="assistant-pill" type="button" className={`assistant-pill${inHeader ? ' assistant-pill--header' : ''}`} aria-expanded={as.open} aria-controls={panelId}
      onClick={() => (as.open ? close() : as.openPanel())}
    >
      <IconAssistant size={20} />
      <span className="assistant-pill__label">{a.pill.label}</span>
      {as.waiting > 0 && !as.open ? <span className="assistant-pill__badge">{plural(as.waiting, a.pill.waiting)}</span> : null}
    </button>
  );

  const onTrap = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!mobile || e.key !== 'Tab' || !panelRef.current) return;
    const f = panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])');
    if (f.length === 0) return;
    const first = f[0]!; const last = f[f.length - 1]!;
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  return (
    <>
      {as.open ? (
        <div
          id={panelId} ref={panelRef} dir={dirOf(currentLang())} role={mobile ? 'dialog' : 'complementary'}
          aria-modal={mobile ? true : undefined} aria-label={a.panel.title}
          className={mobile ? 'assistant-sheet' : 'assistant-panel'} onKeyDown={onTrap}
        >
          <div className="assistant-head">
            <h2 className="assistant-head__title">{a.panel.title}</h2>
            <button type="button" className="btn btn--text assistant-head__link" aria-expanded={privacy} aria-controls="assistant-privacy" onClick={() => setPrivacy((v) => !v)}>
              {a.panel.whatSees}
            </button>
            <div className="assistant-menu">
              <button type="button" className="btn btn--quiet assistant-head__kebab" aria-haspopup="menu" aria-expanded={menu} aria-label={a.panel.menu} onClick={() => setMenu((v) => !v)}>
                <IconKebab size={20} />
              </button>
              {menu ? (
                <div role="menu" className="assistant-menu__list">
                  <button type="button" role="menuitem" className="btn btn--quiet" onClick={() => { setMenu(false); setConfirm(true); }}>{a.panel.newConversation}</button>
                </div>
              ) : null}
            </div>
            <button type="button" className="btn btn--quiet btn--md" onClick={close}>{a.panel.close}</button>
          </div>
          {privacy ? <PrivacyNote onClose={() => setPrivacy(false)} /> : null}
          {as.note ? <AssistantNote kind={as.note} /> : null}
          <AssistantLog />
          <AssistantComposer />
          <NewConversationConfirm open={confirm} onClose={() => { setConfirm(false); setTimeout(() => as.inputRef.current?.focus(), 0); }} />
        </div>
      ) : null}
      {!modal ? (
        <>
          {inHeader ? createPortal(pillButton, inHeader) : pillButton}
          <span className="visually-hidden" role="status">{as.waiting > 0 && !as.open ? a.pill.newReply : ''}</span>
        </>
      ) : null}
    </>
  );
}
