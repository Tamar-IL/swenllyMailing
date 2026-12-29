import { describe, expect, it } from 'vitest'
import { abilities, ALL, browserName, may, needs, needsSecond, rights, ROLES, type Role, type Team } from './roles'
import { move, suffix } from './space'
import { change, readEmails } from './team'
import { clean, scrub } from '../monitor'

const team: Team = { notices: 'a@post.example', members: [{ id: 'a', name: 'א', email: 'a@post.example', role: 'admin', second: true, since: '' }, { id: 'b', name: 'ב', email: 'b@post.example', role: 'staff', second: true, since: '' }], invitations: [] }
describe('roles', () => {
  it('each role has exactly what the table says', () => {
    const table: Record<Role, string> = { admin: 'people import groups files write send domain', manager: 'people import groups files write send domain', staff: 'people groups files write', viewer: '' }
    for (const r of Object.keys(ROLES) as Role[]) expect(abilities({ role: r }).join(' ')).toBe(table[r])
  })
  it('a personal choice counts, a full manager is never cut down, and unknown words are dropped', () => {
    expect(may(rights('viewer', ['files']), 'files')).toBe(true); expect(may(rights('staff', []), 'people')).toBe(false)
    expect(rights('admin', [])).toEqual({ role: 'admin', can: null }); expect(rights('staff', ['write', 'files', 'groups', 'people']).can).toBeNull()
    expect(abilities(rights('viewer', ['team', '__proto__', 'files']))).toEqual(['files'])
  })
  it('whoever reaches the readers needs a second step', () => { expect(needsSecond({ role: 'manager' })).toBe(true); expect(needsSecond({ role: 'staff' })).toBe(false); expect(needsSecond(rights('viewer', ['send']))).toBe(true); expect(needsSecond(rights('manager', []))).toBe(true) })
  it('an unknown action has no ability, so the server refuses it', () => { expect(needs({ do: 'constructor' })).toBeUndefined(); expect(needs({ do: 'send' })).toBe('send'); expect(ALL).toContain(needs({ do: 'add' })) })
})
describe('the team screen', () => {
  it('reads addresses however they were pasted', () => {
    expect(readEmails(' C@post.example,\nd@post.example;c@post.example ', team).emails).toEqual(['c@post.example', 'd@post.example'])
    expect(readEmails('', team).error).toBeTruthy(); expect(readEmails('x', team).error).toBeTruthy(); expect(readEmails('b@post.example', team).error).toContain('כבר בצוות')
  })
  it('changes and takes back', () => {
    const t = change(team, { do: 'invite', emails: ['c@post.example'], role: 'viewer' }); expect(t.invitations[0].role).toBe('viewer'); expect(change(t, { do: 'cancel', id: t.invitations[0].id }).invitations).toEqual([])
    expect(change(team, { do: 'role', user: 'b', role: 'viewer', can: ['files'] }).members[1]).toMatchObject({ role: 'viewer', can: ['files'] }); expect(change(team, { do: 'remove', user: 'b' }).members).toHaveLength(1)
  })
  it('names a browser', () => { expect(browserName('Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/140 Safari/537')).toBe('Chrome · Windows'); expect(browserName('')).toBe('דפדפן') })
})
it('every person in every business has a space of their own, and the first keeps what was there', () => { expect(suffix(null)).toBe(''); expect(suffix({ now: 'a', first: 'a' })).toBe(''); expect(suffix({ now: 'b', first: 'a' })).toBe('.b') })
it('nothing personal leaves with an error report', () => {
  expect(scrub('to miriam@post.example failed')).toBe('to [address] failed'); expect(scrub('x'.repeat(43))).toBe('[token]')
  const e: Parameters<typeof clean>[0] = clean({ message: 'a@b.example', request: { url: 'https://x.example/?q=a@b.example' }, breadcrumbs: [1], exception: { values: [{ value: 'a@b.example' }] } }, 'u1'); expect(JSON.stringify(e)).not.toContain('@'); expect(e.user).toEqual({ id: 'u1' })
})
it('two tabs, two businesses: the tab that stayed behind loads again before it mixes their words', () => {
  const one = move(null, 'u.a', ''); expect(one.reload).toBe(false); const two = move(one.next, 'u.b', ''); expect(two.reload).toBe(true)
  expect(move(two.next, 'u.b', '').reload).toBe(true); expect(move(two.next, 'u.b', '.u.b').reload).toBe(false)
})
