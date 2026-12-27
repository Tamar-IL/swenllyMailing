/** Opens a studio: npm run tenant -- "סטודיו אגוז" egoz owner@example.com */
import { existsSync } from 'node:fs'
import { settings, type Settings } from './config.ts'
import { openDatabase } from './db.ts'
import { createStudio } from './people.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
const [name, handle, owner] = process.argv.slice(2)
if (!owner) { console.error('Usage: npm run tenant -- "<studio name>" <handle> <owner address>'); process.exit(1) }
let set: Settings
try { set = settings(process.env) } catch (e) { console.error((e as Error).message); process.exit(1) }
const db = await openDatabase(set.database)
try { await db.system((q) => createStudio(q, { name, handle, owner })); console.log(`Ready. Join address: ${handle}@${set.domain}`) } catch (e) { console.error((e as Error).message); process.exitCode = 1 }
await db.close()
