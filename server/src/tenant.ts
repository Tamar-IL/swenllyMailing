/** Opens a studio: npm run tenant -- "סטודיו אגוז" egoz owner@example.com */
import { existsSync } from 'node:fs'
import { openDatabase } from './db.ts'
import { createStudio } from './people.ts'

if (existsSync('.env')) process.loadEnvFile('.env')
const [name, handle, owner] = process.argv.slice(2)
if (!owner) { console.error('Usage: npm run tenant -- "<studio name>" <handle> <owner address>'); process.exit(1) }
const db = await openDatabase(process.env.DATABASE_URL || process.env.DATA_DIR || './data')
try { await db.system((q) => createStudio(q, { name, handle, owner })); console.log(`Ready. Join address: ${handle}@${process.env.MAIL_DOMAIN || 'laiby.example'}`) } catch (e) { console.error((e as Error).message); process.exitCode = 1 }
await db.close()
