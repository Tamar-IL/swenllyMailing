/**
 * apps/web/src/pages/ApiDocs.tsx — `/integrations/api-docs`: the public API, for whoever connects the other system. Prose reads
 * right to left; code, routes and names of properties read left to right, each in its own box.
 *
 * The routes, permissions and codes come from the OpenAPI file, which the server's own tests hold to what is served. It is a copy of
 * docs/api/openapi-v1.json, because the image is built without docs/; the same tests keep the two identical.
 */
import { currentLang, dirOf } from '../i18n/lang.ts';
import spec from '../lib/openapi-v1.json';
import { CodeBlock, IntegrationsHeader, OwnerOnly } from '../components/integrations/shared.tsx';
import { useQuery } from '../lib/hooks.tsx';
import type { KeyList } from '../lib/integrations.ts';
import * as ex from '../lib/apiExamples.ts';
import { apiDocs as d } from '../i18n/index.ts';
import { integrations as t } from '../i18n/index.ts';
import type { Scope } from '../i18n/heIntegrations.ts';

type Op = { 'x-permission': string; responses: Record<string, { description: string }> };
export const ROUTES = Object.entries(spec.paths as unknown as Record<string, Record<string, Op>>)
  .flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({ key: `${method.toUpperCase()} ${path}`, method: method.toUpperCase(), path, scope: op['x-permission'] as Scope, op })));
const STATUS = new Map(ROUTES.flatMap((r) => Object.entries(r.op.responses).filter(([s]) => Number(s) >= 400).flatMap(([s, x]) => x.description.split(', ').map((c) => [c, s] as const))));
export const CODES = spec.components.schemas.Error.properties.error.enum;
const SECTIONS = Object.keys(d.page.sections) as (keyof typeof d.page.sections)[];

export function ApiDocsScreen() { return <OwnerOnly><Docs /></OwnerOnly>; }

const Code = ({ code, label = d.page.example }: { code: string; label?: string }) => <CodeBlock code={code} label={label} copyLabel={`${d.page.copy}: ${label}`} copied={d.page.copied} />;
/** What is code inside a sentence: in Hebrew, every Latin word; in English, what the dictionary marks with backticks. */
const CODE_IN = { rtl: /([A-Za-z][\w.-]*(?:-[\w]+)*)/, ltr: /`([^`]+)`/ } as const;
/** The names of properties inside a Hebrew sentence each keep their own direction. */
const Prose = ({ text }: { text: string }) => (
  <p>{text.split(CODE_IN[dirOf(currentLang())]).map((part, i) => (i % 2 ? <code key={i} dir="ltr" className="word-code">{part}</code> : part))}</p>
);

function Docs() {
  const keys = useQuery<KeyList>('/api/api-keys');
  const base = keys.data?.baseUrl ?? `${window.location.origin}/api/v1`;
  const section = (key: keyof typeof d.page.sections, children: React.ReactNode) => (
    <section key={key} className="section docs__section" aria-labelledby={`docs-${key}`}><h2 id={`docs-${key}`} className="section__title" tabIndex={-1}>{d.page.sections[key]}</h2>{children}</section>
  );
  return (
    <>
      <IntegrationsHeader />
      <p className="lead integrations-lead">{d.page.lead}</p>
      <div className="docs">
        <nav className="docs__toc" aria-label={d.page.toc}>
          <ul>{SECTIONS.map((s) => <li key={s}><a href={`#docs-${s}`}>{d.page.sections[s]}</a></li>)}</ul>
          <a className="btn btn--text btn--sm" download="openapi-v1.json" href={`data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(spec, null, 2))}`}>{d.page.download}</a>
        </nav>
        <div className="docs__body">
          {section('start', <>
            {d.start.map((x) => <Prose key={x} text={x} />)}
            <p className="field__label">{d.page.base}</p><Code code={base} label={d.page.base} />
            <p className="field__label">{d.page.example}</p><Code code={ex.curl(base, 'GET', '/account')} />
          </>)}
          {section('limits', <><p>{d.cannot.intro}</p><ul className="docs__list">{d.cannot.items.map((x) => <li key={x}>{x}</li>)}</ul></>)}
          {section('routes', (
            <DocTable caption={d.page.sections.routes} head={[d.columns.route, d.columns.does, d.columns.scope]}
              rows={ROUTES.map((r) => [<code key="c" dir="ltr">{r.method} {r.path}</code>, <Prose key="p" text={d.routes[r.key] ?? r.key} />, t.keys.scope[r.scope]])} />
          ))}
          {section('add', <>{d.add.body.map((x) => <Prose key={x} text={x} />)}<Code code={ex.curl(base, 'POST', '/subscribers', ex.NEW_PERSON)} /><p className="field__label">{d.page.answer}</p><Code code={ex.INVITED} label={d.page.answer} /></>)}
          {section('mailing', <>{d.mailing.body.map((x) => <Prose key={x} text={x} />)}<Code code={ex.curl(base, 'POST', '/mailings', ex.NEW_MAILING)} /></>)}
          {section('paging', <><Prose text={d.paging.body} /><Code code={ex.PAGE} label={d.page.answer} /></>)}
          {section('repeat', <><Prose text={d.repeat.body} /><Code code={ex.curl(base, 'POST', '/groups', { name: 'Shop' }, ['Idempotency-Key: order-1042'])} /></>)}
          {section('rate', <><ul className="docs__list">{d.rate.items.map((x) => <li key={x}>{x}</li>)}</ul><Prose text={d.rate.after} /></>)}
          {section('hooks', <>
            {d.webhooks.body.map((x) => <Prose key={x} text={x} />)}
            <DocTable caption={d.page.sections.hooks} head={[d.columns.event, d.columns.when]} rows={Object.entries(d.webhooks.events).map(([k, v]) => [<code key="c" dir="ltr">{k}</code>, v])} />
            <Code code={ex.EVENT} />
            <h3 className="docs__h3">{d.webhooks.signature}</h3><Prose text={d.webhooks.signatureBody} /><Code code={ex.VERIFY} label={d.webhooks.signature} />
          </>)}
          {section('errors', <>
            <Prose text={d.errorsIntro} /><Code code={ex.ERROR} label={d.page.answer} />
            <DocTable caption={d.page.sections.errors} head={[d.columns.code, d.columns.status, d.columns.means]} rows={CODES.map((c) => [<code key="c" dir="ltr">{c}</code>, <span key="s" className="num">{STATUS.get(c)}</span>, <Prose key="p" text={d.errors[c] ?? c} />])} />
          </>)}
        </div>
      </div>
    </>
  );
}

function DocTable({ caption, head, rows }: { caption: string; head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="docs__table-box" tabIndex={0} role="group" aria-label={caption}>
      <table className="docs__table">
        <caption className="visually-hidden">{caption}</caption>
        <thead><tr>{head.map((x) => <th key={x} scope="col">{x}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => (j === 0 ? <th key={j} scope="row">{c}</th> : <td key={j}>{c}</td>))}</tr>)}</tbody>
      </table>
    </div>
  );
}
