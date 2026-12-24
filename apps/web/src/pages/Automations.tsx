/**
 * apps/web/src/pages/Automations.tsx — `/automations`: the owner's automatic sequences and three ready
 * recipes. Everything is created OFF; turning on is a reviewed step on the detail screen.
 */
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { UserText } from '../lib/bidi.tsx';
import { Button, ErrorState, Loading, Modal, TextField } from '../components/primitives.tsx';
import { InfoStrip, ScreenHeader } from '../components/status.tsx';
import { BroadcastsSubnav } from '../components/subnav.tsx';
import {
  RECIPES, TriggerPicker, autoMessage, delayLabel, emptyTrigger, messageCount, triggerBody, triggerComplete,
  triggerSentence, useStable, type Recipe, type TriggerDraft,
} from '../components/automation.tsx';
import * as he from '../i18n/he.ts';
import * as hg from '../i18n/heGrowth.ts';
import { api, type AutomationView } from '../lib/api.ts';
import { codeOf } from '../lib/ft2.ts';
import { formatNumber } from '../lib/format.ts';
import { useQuery, useToast } from '../lib/hooks.tsx';

export const statusClass = (s: AutomationView['status']): string => `astatus astatus--${s}`;

/** Create, then add the recipe's messages one by one. A taken name gets a number rather than an error. */
export async function createFromRecipe(recipe: Recipe, trigger: TriggerDraft): Promise<{ id: string; complete: boolean }> {
  let created: AutomationView | null = null;
  for (let i = 1; !created; i += 1) {
    try {
      created = (await api<{ automation: AutomationView }>('/api/automations', {
        method: 'POST', body: { name: i === 1 ? recipe.name : `${recipe.name} (${i})`, trigger: triggerBody(trigger) },
      })).automation;
    } catch (err) {
      if (codeOf(err) !== 'automation_name_taken' || i >= 20) throw err;
    }
  }
  try {
    for (const step of recipe.steps) await api(`/api/automations/${created.id}/steps`, { method: 'POST', body: step });
  } catch { return { id: created.id, complete: false }; }
  return { id: created.id, complete: true };
}

export function AutomationsScreen() {
  const list = useQuery<{ automations: AutomationView[] }>('/api/automations');
  const [creating, setCreating] = useState(false);
  const [recipe, setRecipe] = useState<Recipe | null>(null);
  const items = list.data?.automations ?? [];
  const empty = list.data !== null && items.length === 0;

  return (
    <>
      <ScreenHeader title={hg.auto.title} actions={<Button variant="primary" onClick={() => setCreating(true)}>{hg.auto.newOne}</Button>} />
      <BroadcastsSubnav />
      <p className="lead">{hg.auto.intro}</p>

      {list.loading && !list.data ? <Loading label={he.shell.loading} /> : null}
      {list.error ? <ErrorState title={he.errors.loadFailed} onRetry={list.refetch} retryLabel={he.errors.retry} /> : null}

      {empty ? (
        <div className="growth-empty">
          <h2 className="section__title">{hg.auto.emptyTitle}</h2>
          <p className="section__description">{hg.auto.emptyBody}</p>
        </div>
      ) : null}

      {items.length > 0 ? (
        <section aria-labelledby="auto-list">
          <h2 id="auto-list" className="visually-hidden">{hg.auto.listTitle}</h2>
          <ul className="auto-list">
            {items.map((a) => {
              const sent = a.steps.reduce((n, s) => n + s.sent, 0);
              const waiting = a.steps.reduce((n, s) => n + s.waiting, 0);
              return (
                <li key={a.id} className="auto-row">
                  <div className="auto-row__main">
                    <Link to={`/automations/${a.id}`} className="auto-row__name"><UserText value={a.name} /></Link>
                    <span className="auto-row__when">{triggerSentence(a.trigger)}</span>
                  </div>
                  <span className={statusClass(a.status)}>{hg.auto.status[a.status]}</span>
                  <span className="auto-row__meta">{messageCount(a.steps.length)}</span>
                  <span className="auto-row__meta">{he.interpolate(hg.auto.totals, { sent: formatNumber(sent), waiting: formatNumber(waiting) }).join('')}</span>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {list.data ? (
        <section className="section" aria-labelledby="recipes">
          <h2 id="recipes" className="section__title">{hg.auto.recipesTitle}</h2>
          <ul className="recipe-list">
            {RECIPES.map((r) => (
              <li key={r.key} className="recipe">
                <h3 className="recipe__title">{hg.auto.recipes[r.key].title}</h3>
                <p className="recipe__body">{hg.auto.recipes[r.key].body}</p>
                <Button variant="secondary" onClick={() => setRecipe(r)} aria-label={`${hg.auto.useRecipe}: ${hg.auto.recipes[r.key].title}`}>
                  {hg.auto.useRecipe}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <NewAutomationDialog open={creating} onClose={() => setCreating(false)} />
      <RecipeDialog recipe={recipe} onClose={() => setRecipe(null)} />
    </>
  );
}

function NewAutomationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<TriggerDraft>(emptyTrigger);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const close = useStable(onClose);
  useEffect(() => { if (open) { setName(''); setTrigger(emptyTrigger); setError(null); } }, [open]);

  const submit = async () => {
    if (inFlight.current) return;
    if (name.trim() === '') { setError(hg.auto.errors['automation_name_invalid']!); return; }
    if (!triggerComplete(trigger)) { setError(hg.auto.errors['automation_trigger_invalid']!); return; }
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = await api<{ automation: AutomationView }>('/api/automations', { method: 'POST', body: { name, trigger: triggerBody(trigger) } });
      toast(hg.auto.createdToast);
      navigate(`/automations/${out.automation.id}`);
    } catch (err) { setError(autoMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <Modal
      open={open} title={hg.auto.newOne} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{hg.auto.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{hg.auto.create}</Button>
        </>
      )}
    >
      <form className="mini-form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField label={hg.auto.nameLabel} help={hg.auto.nameHelp} value={name} data-autofocus onChange={(e) => { setName(e.currentTarget.value); setError(null); }} />
        <TriggerPicker value={trigger} onChange={(t) => { setTrigger(t); setError(null); }} />
      </form>
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}

function RecipeDialog({ recipe, onClose }: { recipe: Recipe | null; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [trigger, setTrigger] = useState<TriggerDraft>(emptyTrigger);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const close = useStable(onClose);
  useEffect(() => { if (recipe) { setTrigger({ ...emptyTrigger, kind: recipe.trigger }); setError(null); } }, [recipe]);
  if (!recipe) return null;

  const submit = async () => {
    if (inFlight.current) return;
    if (!triggerComplete(trigger)) { setError(hg.auto.errors['automation_trigger_invalid']!); return; }
    inFlight.current = true; setBusy(true); setError(null);
    try {
      const out = await createFromRecipe(recipe, trigger);
      toast(out.complete ? hg.auto.createdToast : hg.auto.partialToast);
      navigate(`/automations/${out.id}`);
    } catch (err) { setError(autoMessage(err)); }
    finally { inFlight.current = false; setBusy(false); }
  };

  return (
    <Modal
      open title={hg.auto.recipes[recipe.key].title} onClose={close}
      footer={(
        <>
          <Button variant="secondary" onClick={close}>{hg.auto.cancel}</Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>{hg.auto.create}</Button>
        </>
      )}
    >
      <p>{hg.auto.recipeWill}</p>
      <ul className="recipe-steps">
        {recipe.steps.map((s) => (
          <li key={s.delayMinutes}><span className="recipe-steps__when">{delayLabel(s.delayMinutes)}</span> <span>{s.subject}</span></li>
        ))}
      </ul>
      {recipe.trigger === 'subscribed' ? null : <TriggerPicker only value={trigger} onChange={(t) => { setTrigger(t); setError(null); }} />}
      {error ? <InfoStrip tone="warn"><p role="alert">{error}</p></InfoStrip> : null}
    </Modal>
  );
}
