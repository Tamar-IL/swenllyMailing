/** Opens a studio: npm run tenant -- "סטודיו אגוז" egoz owner@example.com */
import { existsSync } from 'node:fs'
import { clearSecond } from './account.ts'
import { settings, type Settings } from './config.ts'
import { openDatabase } from './db.ts'
import { createStudio } from './people.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
const [name, handle, owner] = process.argv.slice(2), reset = name === 'reset-second' ? handle : ''
if (!owner && !reset) { console.error('Usage: npm run tenant -- "<studio name>" <handle> <owner address>\n       npm run tenant -- reset-second <address>   (for someone who lost every second step; check who asks first)'); process.exit(1) }
let set: Settings
try { set = settings(process.env) } catch (e) { console.error((e as Error).message); process.exit(1) }
const db = await openDatabase(set.database)
try {
  if (reset) { await db.system(async (q) => { const [u] = await q('select id from users where email = $1', [reset.toLowerCase()]); if (!u) throw new Error('nobody has this address'); await clearSecond(q, u.id, new Date()); await q("insert into audit (tenant_id, actor, action, detail) select tenant_id, 'operator', 'second.reset', jsonb_build_object('user', user_id) from members where user_id = $1", [u.id]) }); console.log('Done. At the next sign-in a new second step is chosen.') }
  else { await db.system((q) => createStudio(q, { name, handle, owner })); console.log(`Ready. Join address: ${handle}@${set.domain}`) }
} catch (e) { console.error((e as Error).message); process.exitCode = 1 }
await db.close()
