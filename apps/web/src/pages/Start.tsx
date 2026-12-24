/**
 * apps/web/src/pages/Start.tsx — `/start`, the AI-first onboarding screen (doc 21 §2, visual 23 §3).
 *
 * Who lands here (§2.1) is decided by `AssistantProvider.landing` and the Home route; this screen only
 * renders. It has no sidebar and no floating pill (the conversation IS the page). The first message is
 * fixed text rendered by the app, so it appears at once, costs nothing and cannot be wrong; the add-
 * recipients card follows it, so a first-time owner can finish setup by pressing buttons.
 *
 * `הגדרה ידנית` is in the top bar AND the rail, always (founder P3-M1).
 */
import { useEffect, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { AssistantComposer, AssistantLog, AssistantNote, QuickReplies } from '../components/assistant.tsx';
import { AddRecipientsCard } from '../components/assistantCards.tsx';
import { Loading } from '../components/primitives.tsx';
import { ManualSetupButton, SenderAsk, SetupChecklist } from '../components/setup.tsx';
import { useAssistant } from '../lib/assistant.tsx';
import { useAuth, useMe } from '../lib/hooks.tsx';
import { SETUP_STEPS, useSetup } from '../lib/setup.tsx';
import { formatNumber } from '../lib/format.ts';
import { assistantWords } from '../i18n/index.ts';
const a = assistantWords.a;
import { setupWords as hs } from '../i18n/index.ts';
import { main as he } from '../i18n/index.ts';

function FirstMessage({ name }: { name: string }) {
  const brand = <span lang="en">{a.start.brand}</span>;
  // Who the assistant is comes first. What happens to words typed to it is said where they are typed, before any can be sent.
  const [first] = a.start.lines; const plan = a.start.lines[3];
  return (
    <div className="msg msg--assistant msg--first">
      <span className="visually-hidden">{a.prefix.assistant}</span>
      <span className="msg__label" aria-hidden="true">{a.labels.assistant}</span>
      <p className="msg__text">{name ? a.start.greeting.replace('{name}', () => name) : a.start.greetingBare}</p>
      <p className="msg__text">{he.interpolate(first!, { brand }).map((p, i) => <span key={i}>{p as React.ReactNode}</span>)}</p>
      <p className="msg__text">{plan}</p>
      <p className="msg__text">{a.start.hands}</p>
      <p className="msg__text msg__text--cta">{a.start.cta}</p>
    </div>
  );
}

export function StartScreen() {
  const as = useAssistant();
  const setup = useSetup();
  const me = useMe();
  const { signOut } = useAuth();
  const [stripOpen, setStripOpen] = useState(false);
  const recorded = useRef(false);

  // The owner has now seen the first session: record the choice so the next login lands on Home
  // ("returning login": doc 21 §2.1). F7 is insert-once, so this cannot change the recorded first mode.
  const needsRecord = as.usable && setup.status === 'ready' && (setup.setup?.lastMode ?? null) === null;
  useEffect(() => {
    if (!needsRecord || recorded.current) return;
    recorded.current = true;
    void setup.setMode('assistant');
  }, [needsRecord, setup]);

  if (as.configState === 'loading') return <div className="boot"><Loading label={he.shell.loading} /></div>;
  // No assistant for this owner (off, kill switch, unavailable): the product must look finished, not broken.
  if (!as.usable) return <Navigate to="/" replace />;

  const s = setup.setup;
  const next = s?.nextStep ?? null;
  const stripText = s && !s.complete && next
    ? he.interpolate(a.start.mobileStrip, { n: formatNumber(SETUP_STEPS.indexOf(next) + 1), total: formatNumber(s.total), name: hs.stepName[next] }).join('')
    : a.start.mobileStripDone;
  const showChips = !as.chipsDone && !as.ownerWrote;

  const pick = (label: string) => {
    as.markChipsDone();
    if (label === a.start.chips.noFile) {
      as.appendOwnerText(label);
      as.appendAssistantText(a.start.noFile.join('\n'), { kind: 'import_upload', refId: null, step: 'paste' });
    } else as.offerText(label);
  };

  const lead = (
    <>
      <FirstMessage name={me.user.displayName} />
      <SenderAsk card />
      <div className="msg msg--card"><span className="visually-hidden">{a.prefix.card}</span><AddRecipientsCard /></div>
      {showChips ? <QuickReplies labels={[a.start.chips.pending, a.start.chips.why, a.start.chips.noFile]} onPick={pick} /> : null}
    </>
  );

  return (
    <div className="start-shell">
      <a className="skip-link" href="#start-main">{he.shell.skipToContent}</a>
      <header className="start-bar">
        <span className="start-bar__brand" lang="en">{a.start.brand}</span>
        <div className="start-bar__actions">
          <ManualSetupButton />
          <button type="button" className="btn btn--quiet btn--md" onClick={() => void signOut()}>{a.start.signOut}</button>
        </div>
      </header>
      <button
        type="button" className="start-strip" aria-expanded={stripOpen} aria-controls="start-rail" onClick={() => setStripOpen((v) => !v)}
      >
        <span>{stripText}</span><span aria-hidden="true">{stripOpen ? '▴' : '▾'}</span>
        <span className="visually-hidden">{stripOpen ? a.start.mobileStripClose : a.start.mobileStripOpen}</span>
      </button>
      <div className="start">
        <main className="start__main" id="start-main">
          <h1 className="visually-hidden">{a.start.title}</h1>
          {as.note ? <AssistantNote kind={as.note} /> : null}
          <AssistantLog scroll={false} lead={lead} />
          <div className="start__dock"><AssistantComposer large /></div>
        </main>
        <aside className={`start__rail${stripOpen ? ' is-open' : ''}`} id="start-rail" aria-label={a.start.railLabel}>
          <SetupChecklist />
          <ManualSetupButton className="btn--lg start__rail-manual" />
        </aside>
      </div>
    </div>
  );
}
