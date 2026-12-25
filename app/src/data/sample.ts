/** MOCK list for trying the import without a file. It holds one of every problem the review step handles. */
import type { Db } from './types'
import type { Sheet } from './parse'
import { random } from './seed'

export function sampleSheet(db: Db): Sheet {
  const r = random(21), rows: string[][] = [['שם', 'דוא״ל', 'טלפון', 'עיר']], cities = ['ירושלים', 'בני ברק', 'בית שמש', 'אלעד', 'אשדוד', 'מודיעין עילית']
  const names = ['אהרן ברגר', 'מרים שטרן', 'דוד אדלר', 'חנה פולק', 'יצחק רובין', 'שולמית כץ', 'צבי הרשקוביץ', 'דבורה אייזנברג', 'נתן שפירא', 'יוכבד לנדאו', 'אלעזר ביטון', 'פנינה סופר']
  const line = (name: string, mail: string) => rows.push([name, mail, `05${Math.floor(r() * 9)}-000-0${100 + Math.floor(r() * 900)}`, cities[Math.floor(r() * cities.length)]])
  for (let i = 0; i < 186; i++) line(names[i % names.length], `contact${100 + i}@example.${['com', 'org', 'net'][i % 3]}`)
  const at = (i: number, mail: string) => { rows[i][1] = mail }
  at(9, 'contact108@example.con'); at(23, 'contact122@example.cmo'); at(38, 'contact 137@example.com'); at(57, 'contact156example.com'); at(74, 'contact173@@example.com'); at(91, ''); at(112, 'contact211@example,com')
  at(130, 'contact109@example.com'); at(131, 'contact112@example.com')
  const of = (s: string, n: number) => db.subscribers.filter((x) => x.status === s).slice(0, n)
  for (const s of [...of('active', 6), ...of('pending', 1), ...of('removed', 2), ...of('blocked', 1)]) line(s.name, s.email)
  return { rows, name: 'רשימה לדוגמה.csv' }
}
