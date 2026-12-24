/** Settings: what readers may choose by mail. */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Checkbox, CopyButton, ErrorState, Loading, Modal, TextField } from '../primitives.tsx';
import { Section } from '../status.tsx';
import { Machine } from '../../lib/bidi.tsx';
import * as he from '../../i18n/he.ts';
import * as hp from '../../i18n/hePreferences.ts';
import { api, ApiError } from '../../lib/api.ts';
import { useQuery, useToast } from '../../lib/hooks.tsx';

type Topic = { groupId: string; name: string; about: string };
type Config = { enabled: boolean; pause: boolean; topicsOnly: boolean; topics: Topic[] };
export type PreferenceScreen = {
  config: Config;
  groups: { id: string; name: string; members: number }[];
  stats: { topics: Record<string, number>; answered: number; noGeneral: number; paused: number };
  address: string;
  limits: { topics: number; pauseDays: number };
};
type Preview = { mail: { subject: string; textBody: string } };

const messageOf = (err: unknown, otherwise: string): string => (err instanceof ApiError ? hp.errors[err.code] ?? otherwise : otherwise);

export function PreferencesSection() {
  const toast = useToast();
  const stored = useQuery<PreferenceScreen>('/api/preferences');
  const [screen, setScreen] = useState<PreferenceScreen | null>(null);
  const [config, setConfig] = useState<Config | null>(null);
  const [picked, setPicked] = useState('');
  const [preview, setPreview] = useState<{ of: string; mail: Preview['mail'] } | null>(null);
  const [busy, setBusy] = useState<'save' | 'preview' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (stored.data) { setScreen(stored.data); setConfig(stored.data.config); } }, [stored.data]);
  useEffect(() => { if (config && window.location.hash === '#preferences') document.getElementById('preferences')?.scrollIntoView(); }, [config !== null]);   // eslint-disable-line react-hooks/exhaustive-deps

  const change = (patch: Partial<Config>) => { setError(null); setConfig((c) => (c ? { ...c, ...patch } : c)); };
  const topic = (i: number, patch: Partial<Topic>) => change({ topics: config!.topics.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const move = (i: number, by: -1 | 1) => {
    const next = [...config!.topics];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    change({ topics: next });
  };

  const send = async (kind: 'save' | 'preview') => {
    if (!config) return;
    setBusy(kind); setError(null);
    try {
      if (kind === 'save') {
        const out = await api<PreferenceScreen>('/api/preferences', { method: 'POST', body: config });
        setScreen(out); setConfig(out.config); toast(hp.section.saved);
      } else {
        const out = await api<Preview>('/api/preferences/preview', { method: 'POST', body: config });
        setPreview({ of: JSON.stringify(config), mail: out.mail });
      }
    } catch (err) { setError(messageOf(err, kind === 'save' ? hp.failed : hp.previewFailed)); } finally { setBusy(null); }
  };

  const free = screen && config ? screen.groups.filter((g) => !config.topics.some((t) => t.groupId === g.id)) : [];
  const full = screen !== null && config !== null && config.topics.length >= screen.limits.topics;
  const dirty = screen !== null && config !== null && JSON.stringify(config) !== JSON.stringify(screen.config);

  return (
    <Section id="preferences" title={hp.section.title} description={hp.section.intro}>
      {stored.loading && !screen ? <Loading label={he.shell.loading} /> : null}
      {stored.error ? <ErrorState title={he.errors.loadFailed} onRetry={stored.refetch} retryLabel={he.errors.retry} /> : null}
      {screen && config ? (
        <div className="prefs">
          <Checkbox label={hp.section.enabled} checked={config.enabled} onChange={(enabled) => change({ enabled })} />
          {!config.enabled ? <p className="footnote">{screen.stats.answered > 0 ? hp.section.offKept : hp.section.off}</p> : null}

          <div>
            <h4 className="prefs__heading">{hp.section.topicsTitle}</h4>
            <p className="field__help">{hp.section.topicsHelp}</p>
          </div>
          {config.topics.length === 0 ? <p className="prefs__empty">{hp.section.none}</p> : (
            <ol className="prefs__topics">
              {config.topics.map((t, i) => {
                const group = screen.groups.find((g) => g.id === t.groupId);
                const label = t.name.trim() || group?.name || String(i + 1);
                return (
                  <li key={t.groupId} className="prefs__topic">
                    <span className="prefs__number num" aria-hidden="true">{hp.section.number(i + 1)}</span>
                    <div className="prefs__fields">
                      <TextField label={hp.section.publicName} maxLength={40} value={t.name} onChange={(e) => topic(i, { name: e.currentTarget.value })} />
                      <TextField label={hp.section.about} maxLength={120} value={t.about} onChange={(e) => topic(i, { about: e.currentTarget.value })} />
                      <p className="footnote">
                        {group ? <>{hp.section.group(group.name)} · {hp.section.chose(screen.stats.topics[t.groupId] ?? 0)}</> : <span className="field__error">{hp.section.gone}</span>}
                      </p>
                      <div className="row-actions">
                        {i > 0 ? <Button variant="secondary" aria-label={hp.section.up(label)} onClick={() => move(i, -1)}>{hp.section.upShort}</Button> : null}
                        {i < config.topics.length - 1 ? <Button variant="secondary" aria-label={hp.section.down(label)} onClick={() => move(i, 1)}>{hp.section.downShort}</Button> : null}
                        <Button variant="secondary" aria-label={hp.section.remove(label)} onClick={() => change({ topics: config.topics.filter((_, j) => j !== i) })}>{hp.section.removeShort}</Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {full ? <p className="footnote">{hp.section.full(screen.limits.topics)}</p>
            : screen.groups.length === 0 ? <p className="footnote">{hp.section.noGroups} <Link to="/groups">{hp.section.toGroups}</Link></p>
              : free.length > 0 ? (
                <div className="prefs__add">
                  <label className="field__label" htmlFor="prefs-add">{hp.section.addFrom}</label>
                  <select id="prefs-add" className="input select" value={picked} onChange={(e) => setPicked(e.currentTarget.value)}>
                    <option value="">{hp.section.choose}</option>
                    {free.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  {picked === '' ? null : <Button variant="secondary" onClick={() => {
                    const g = free.find((x) => x.id === picked);
                    if (g) change({ topics: [...config.topics, { groupId: g.id, name: g.name.slice(0, 40), about: '' }] });
                    setPicked('');
                  }}>{hp.section.add}</Button>}
                </div>
              ) : null}
          <p className="footnote">{hp.section.general}</p>

          <Checkbox label={hp.section.pause(screen.limits.pauseDays)} checked={config.pause} onChange={(pause) => change({ pause })} />
          <div>
            <Checkbox label={hp.section.topicsOnly} checked={config.topicsOnly}
              onChange={(on) => { if (on) setAsking(true); else change({ topicsOnly: false }); }} />
            <p className="footnote">{hp.section.topicsOnlyHelp}</p>
          </div>

          <p className="prefs__stats">
            {hp.section.stats(screen.stats.answered)}
            {screen.stats.noGeneral > 0 ? ` · ${hp.section.statsNoGeneral(screen.stats.noGeneral)}` : ''}
            {screen.stats.paused > 0 ? ` · ${hp.section.statsPaused(screen.stats.paused)}` : ''}
          </p>

          <div>
            <p className="field__label">{hp.section.addressLabel}</p>
            <p className="field__help">{hp.section.address}</p>
            <span className="with-copy">
              <Machine value={screen.address} />
              <CopyButton value={screen.address} label={he.shell.copy} toastMessage={he.shell.copied} />
            </span>
          </div>

          {error ? <p className="field__error" role="alert">{error}</p> : null}
          <div className="row-actions">
            <Button variant="primary" loading={busy === 'save'} onClick={() => void send('save')}>{hp.section.save}</Button>
            {config.topics.length === 0 ? null : <Button variant="secondary" loading={busy === 'preview'} onClick={() => void send('preview')}>{hp.section.preview}</Button>}
            {dirty ? <span className="footnote" role="status">{hp.section.unsaved}</span> : null}
          </div>

          {preview ? (
            <div className="prefs__preview" role="region" aria-label={hp.section.previewTitle}>
              <p className="field__label">{hp.section.previewTitle}</p>
              {preview.of !== JSON.stringify(config) ? <p className="footnote" role="status">{hp.section.previewStale}</p> : null}
              <p className="prefs__subject"><span className="muted">{hp.section.previewSubject}: </span><bdi>{preview.mail.subject}</bdi></p>
              <pre className="paste-block prefs__body" tabIndex={0} dir="rtl">{preview.mail.textBody}</pre>
            </div>
          ) : null}
        </div>
      ) : null}

      <Modal open={asking} title={hp.section.confirmOnlyTitle} onClose={() => setAsking(false)}
        footer={(
          <>
            <Button variant="secondary" onClick={() => setAsking(false)}>{hp.section.cancel}</Button>
            <Button variant="primary" onClick={() => { change({ topicsOnly: true }); setAsking(false); }}>{hp.section.confirmOnlyYes}</Button>
          </>
        )}>
        <p>{hp.section.confirmOnly}</p>
      </Modal>
    </Section>
  );
}
