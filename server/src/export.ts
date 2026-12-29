/** Everything one business has, in one ZIP: tables that open in Excel, every mail as a page, and the original files and pictures. */
import { valueText } from '../../app/src/data/table.ts'
import { fieldsOf } from './fields.ts'
import { noteOf, titleOf, nameOf, ACTORS, type Facts } from '../../app/src/data/activity.ts'
import { wall } from '../../app/src/data/calendar.ts'
import { ROLES, type Role } from '../../app/src/data/roles.ts'
import { audit, fresh, type Site, type Who } from './account.ts'
import type { Q, Row } from './db.ts'
import { letterOf } from './render.ts'
import { Problem, studio } from './studio.ts'
import { tellOthers } from './team.ts'
import { safeName, zip } from './zip.ts'

const p2 = (n: number) => String(n).padStart(2, '0')
/** Israel time, written so that Excel sorts it. */
export const stamp = (d: Date | null | undefined) => { if (!d) return ''; const w = wall(d); return `${w.getFullYear()}-${p2(w.getMonth() + 1)}-${p2(w.getDate())} ${p2(w.getHours())}:${p2(w.getMinutes())}` }
/** A name a stranger wrote must stay a name: Excel would run a cell that starts like a formula. */
export const cell = (v: unknown) => { const s = v == null ? '' : v instanceof Date ? stamp(v) : String(v), safe = /^[\s]*[=+\-@]/.test(s) && typeof v !== 'number' ? "'" + s : s; return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe }
const line = (cells: unknown[]) => cells.map(cell).join(',') + '\r\n'

const STATUS: Record<string, string> = { active: 'פעיל', removed: 'הוסר', blocked: 'חסום', draft: 'טיוטה', scheduled: 'מתוזמן', sending: 'בשליחה', sent: 'נשלח', queued: 'ממתין', delivered: 'נמסר', bounced: 'הכתובת לא קיימת', failed: 'נכשל', cancelled: 'בוטל', asked: 'ממתין לתשובה', refused: 'לא נשלח' }
const SOURCE: Record<string, string> = { mail: 'מייל', form: 'טופס', import: 'ייבוא', manual: 'ידני' }
const said = (t: Record<string, string>, v: string) => t[v] ?? v
const faceName = (email: string, type: string) => `${safeName(email, 120)}.${type === 'image/png' ? 'png' : 'jpg'}`
type Table = { file: string; head: string[]; sql: string; /** Unique columns, in order, for reading in parts. */ key: string[]; row: (r: Row) => unknown[] }
const PART = 5000

/** Leaves a permit that works once, for this session, within two minutes. */
export async function askExport(site: Site, w: Who, now: Date): Promise<void> {
  if (w.role !== 'admin') throw new Problem('רק מנהלים מלאים יכולים לייצא את כל הנתונים', 403)
  fresh(w, now)
  await site.db.system(async (q) => {
    await q('select pg_advisory_xact_lock(hashtext($1))', ['export ' + w.tenant])
    const [n] = await q("select count(*)::int as n from audit where tenant_id = $1 and action = 'export' and at > $2", [w.tenant, new Date(now.getTime() - 36e5)])
    if (n.n >= 5) throw new Problem('הנתונים כבר יוצאו כמה פעמים בשעה האחרונה. אפשר לנסות שוב בעוד שעה', 429)
    const [t] = await q('select name from tenants where id = $1', [w.tenant])
    await audit(q, w.tenant, w.id, 'export', {}, now); await tellOthers(q, site, w, `כל הנתונים של ${t.name} יוצאו לקובץ`, now)
  })
}

export async function writeExport(site: Site, w: Who, names: Record<string, string>, out: (b: Buffer) => Promise<void>, now: Date): Promise<void> {
  const read = <T>(f: (q: Q) => Promise<T>) => site.db.tenant(w.tenant, f), z = zip(out, wall(now)), whose = (id: unknown) => (id ? names[String(id)] ?? ACTORS[String(id)] ?? '' : '')
  const fields = await read(fieldsOf), s = await read((q) => studio(q, w.tenant, site.domain)), counts: string[] = []
  const tables: Table[] = [
    { file: 'מנויים', head: ['שם', 'מייל', 'מצב', 'מקור', 'קבוצות', 'הצטרפו', 'הסתיים', 'סיבה', 'פרטים נוספים', 'תמונה', 'נוסף על ידי', 'עודכן', 'עודכן על ידי'], key: ['id'], sql: "select s.*, (select type from faces f where f.tenant_id = s.tenant_id and f.id = s.face) as face_type, (select string_agg(g.name, '; ' order by g.name) from memberships m join groups g on g.tenant_id = m.tenant_id and g.id = m.group_id and g.deleted_at is null where m.tenant_id = s.tenant_id and m.subscriber_id = s.id) as in_groups from subscribers s", row: (r) => [r.name, r.email, said(STATUS, r.status), said(SOURCE, r.source), r.in_groups, r.joined_at, r.ended_at, r.ended_reason, fields.flatMap((f) => (r.extra?.[f.id] ? [`${f.name}: ${valueText(f, r.extra[f.id])}`] : [])).join('; '), r.face && faceName(r.email, r.face_type), whose(r.created_by), r.edited_at, whose(r.edited_by)] },
    { file: 'רישום הסכמה', head: ['מייל', 'מתי', 'מקור', 'מה נכתב'], key: ['id'], sql: 'select * from consents', row: (r) => [r.email, r.at, said(SOURCE, r.source), r.body] },
    { file: 'קבוצות', head: ['שם', 'כתובת הצטרפות', 'נושא התשובה', 'התשובה', 'נוצרה'], key: ['audience'], sql: "select j.audience, j.slug, j.subject, j.body, g.name, g.created_at from joins j left join groups g on g.tenant_id = j.tenant_id and g.id = j.audience where j.audience = 'all' or g.deleted_at is null", row: (r) => [r.name ?? 'הרשימה הכללית', `${s.handle}${r.slug ? '+' + r.slug : ''}@${s.domain}`, r.subject, r.body, r.created_at] },
    { file: 'דיוורים', head: ['שם', 'נושא', 'מצב', 'מועד', 'קהל', 'נשלחו', 'נמסרו', 'השיבו', 'ביקשו הסרה', 'כתובות שלא קיימות', 'דיווחו כדואר זבל', 'נוצר על ידי', 'מזהה'], key: ['id'], sql: "select c.id, c.title, c.subject, c.status, c.at, c.created_by, coalesce(c.audience_name, g.name, case when c.audience = 'all' then 'כל המנויים' else '' end) as whom, d.* from campaigns c left join groups g on g.tenant_id = c.tenant_id and g.id = c.audience left join lateral (select count(*) filter (where status in ('sent', 'delivered', 'bounced'))::int as went, count(*) filter (where status = 'delivered')::int as came, count(replied_at)::int as replied, count(left_at)::int as gone, count(*) filter (where status = 'bounced')::int as bad, count(spam_at)::int as spam from deliveries x where x.tenant_id = c.tenant_id and x.campaign_id = c.id) d on true where c.deleted_at is null and c.kind is null", row: (r) => [r.title, r.subject, said(STATUS, r.status), r.at, r.whom, r.went, r.came, r.replied, r.gone, r.bad, r.spam, whose(r.created_by), r.id] },
    { file: 'מסירות', head: ['דיוור', 'מייל', 'מצב', 'נשלח', 'השיבו', 'ביקשו הסרה', 'דיווחו כדואר זבל'], key: ['campaign_id', 'subscriber_id'], sql: 'select d.campaign_id, d.subscriber_id, d.email, d.status, d.sent_at, d.replied_at, d.left_at, d.spam_at, c.title from deliveries d join campaigns c on c.tenant_id = d.tenant_id and c.id = d.campaign_id', row: (r) => [r.title, r.email, said(STATUS, r.status), r.sent_at, r.replied_at, r.left_at, r.spam_at] },
    { file: 'מיילים שהתקבלו', head: ['מתי', 'שם', 'מייל', 'מה קרה', 'סיבה', 'תוכן (נשמר 30 יום)'], key: ['id'], sql: "select id, at, name, sender, outcome, reason, body from inbound where outcome <> 'erased'", row: (r) => [r.at, r.name, r.sender, titleOf(r.outcome === 'dismissed' ? 'dismiss' : r.outcome), /[א-ת]/.test(r.reason ?? '') ? r.reason : '', r.body] },
    { file: 'בקשות לקבצים', head: ['מתי', 'שם', 'מייל', 'קובץ', 'מה קרה'], key: ['id'], sql: 'select r.id, r.at, r.name, r.email, r.outcome, f.title from file_requests r join files f on f.tenant_id = r.tenant_id and f.id = r.file_id', row: (r) => [r.at, r.name, r.email, r.title, said(STATUS, r.outcome)] },
    { file: 'יומן פעילות', head: ['מתי', 'מי', 'פעולה', 'פרטים'], key: ['id'], sql: 'select * from audit', row: (r) => { const f = r.detail as Facts; return [r.at, whose(r.actor), titleOf(nameOf(r.action, (r.detail as Row).on)), [f.title ?? f.name ?? f.email ?? f.sender ?? f.domain, f.count && `${f.count} מנויים`, noteOf({ do: r.action, facts: { ...f, group: undefined, reason: /[א-ת]/.test(f.reason ?? '') ? f.reason : undefined, fields: undefined } })].filter(Boolean).join(' · ')] } },
    { file: 'הודעות לתמיכה', head: ['מתי', 'הודעה'], key: ['id'], sql: 'select id, at, body from support', row: (r) => [r.at, r.body] },
  ]
  for (const t of tables) {
    let n = 0
    await z.add(`טבלאות/${t.file}.csv`, (async function* () {
      yield '\ufeff' + line(t.head)
      for (let last: unknown[] | undefined; ;) {
        const cols = t.key.map((k) => `x.${k}`).join(', ')
        const rows: Row[] = await read((q) => q(`select * from (${t.sql}) x ${last ? `where (${cols}) > (${t.key.map((_, i) => '$' + (i + 1)).join(', ')})` : ''} order by ${cols} limit ${PART}`, last ?? []))
        if (rows.length) yield rows.map((r) => line(t.row(r))).join('')
        n += rows.length; if (rows.length < PART) return
        last = t.key.map((k) => rows.at(-1)![k])
      }
    })())
    counts.push(`${t.file}: ${n.toLocaleString('he-IL')}`)
  }
  const team = await site.db.system((q) => q('select u.email, u.name, m.role, m.created_at from members m join users u on u.id = m.user_id where m.tenant_id = $1 order by m.created_at', [w.tenant]))
  await z.add('טבלאות/צוות.csv', ['\ufeff' + line(['שם', 'מייל', 'תפקיד', 'בצוות מאז']) + team.map((m) => line([m.name, m.email, ROLES[m.role as Role].label, m.created_at])).join('')])
  const list = (sql: string) => read((q) => q(sql)), one = (sql: string, id: string) => read(async (q) => (await q(sql, [id]))[0])
  for (const { id } of await list('select id from campaigns where deleted_at is null and kind is null order by at, id')) {
    const c = await one("select title, at, updated_at, case status when 'draft' then coalesce(doc, content) else content end as content from campaigns where id = $1", id); if (!c) continue
    const page = letterOf({ studio: s.name, address: `${s.handle}@${s.domain}`, content: c.content, base: site.base })({ to: w.email, name: '' })
    await z.add(`דיוורים/${stamp(c.at ?? c.updated_at).slice(0, 10)} ${safeName(c.title)}.html`, [page.html ?? ''])
  }
  for (const { id } of await list('select id from files where deleted_at is null order by title, id')) { const f = await one('select name, bytes from files where id = $1 and deleted_at is null', id); if (f?.bytes) await z.add(`קבצים/${safeName(f.name, 120)}`, [Buffer.from(f.bytes)]) }
  for (const { id } of await list('select id from media order by created_at, id')) { const m = await one('select type, bytes from media where id = $1', id); if (m) await z.add(`תמונות/${id}.${m.type === 'image/png' ? 'png' : 'jpg'}`, [Buffer.from(m.bytes)]) }
  for (const { id } of await list('select id from subscribers where face is not null order by id')) { const f = await one('select s.email, f.type, f.bytes from subscribers s join faces f on f.tenant_id = s.tenant_id and f.id = s.face where s.id = $1', id); if (f) await z.add(`תמונות מנויים/${faceName(f.email, f.type)}`, [Buffer.from(f.bytes)]) }
  await z.add('קראו אותי.txt', ['\ufeff' + [`כל הנתונים של ${s.name} ב־Laiby`, `יוצאו ב־${stamp(now)} על ידי ${w.name || w.email}`, '', ...counts, '',
    'טבלאות: קבצים שנפתחים ב־Excel. השעות לפי שעון ישראל.', 'דיוורים: כל דיוור, גם טיוטה, כעמוד שנפתח בדפדפן. התמונות נטענות מהאתר.', 'קבצים ותמונות: המקור, כמו שהועלה.', 'תמונות מנויים: תמונה לכל מנוי, לפי הכתובת. השם של הקובץ מופיע בטבלת המנויים.', '',
    'מה לא נמצא כאן: טפסים ותרשימים, שיחות עם לייבי, שנשמרות בדפדפן של מי שכתבו אותן, ומה שנמצא בסל המחזור.', 'הקובץ מכיל כתובות ופרטים של אנשים. כדאי לשמור אותו במקום מוגן, ולמחוק עותקים שלא צריך.'].join('\r\n') + '\r\n'])
  await z.end()
}
