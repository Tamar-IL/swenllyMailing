import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { settings } from '../src/config.ts'

const GOOD = { NODE_ENV: 'production', DATABASE_URL: 'postgres://u:p@laiby-db:5432/laiby', MAIL_DOMAIN: 'laiby.app', PUBLIC_URL: 'https://laiby.app', MAILGUN_SIGNING_KEY: 'a', BREVO_KEY: 'b', BREVO_HOOK_TOKEN: 'c'.repeat(32), PROXIES: '1', SECRET_KEY: 's'.repeat(40) }
describe('settings', () => {
  it('a complete production setup is read', () => { const s = settings(GOOD); assert.deepEqual([s.domain, s.base, s.proxies, s.port], ['laiby.app', 'https://laiby.app', 1, 8787]) })
  it('capitals, spaces and a closing slash do no harm', () => { const s = settings({ ...GOOD, MAIL_DOMAIN: ' Laiby.App ', PUBLIC_URL: 'https://laiby.app/' }); assert.deepEqual([s.domain, s.base], ['laiby.app', 'https://laiby.app']) })
  it('production names every missing setting at once', () => assert.throws(() => settings({ NODE_ENV: 'production' }), (e: Error) => ['DATABASE_URL', 'MAIL_DOMAIN', 'PUBLIC_URL', 'MAILGUN_SIGNING_KEY', 'BREVO_KEY', 'BREVO_HOOK_TOKEN', 'PROXIES', 'SECRET_KEY'].every((k) => e.message.includes(`${k} is missing`))))
  for (const [k, v] of [['PUBLIC_URL', 'http://laiby.app'], ['PUBLIC_URL', 'https://laiby.app/app'], ['PUBLIC_URL', 'laiby.app'], ['MAIL_DOMAIN', 'https://laiby.app'], ['MAIL_DOMAIN', 'info@laiby.app'], ['BREVO_HOOK_TOKEN', 'short'], ['PROXIES', 'yes'], ['DATABASE_URL', './data']])
    it(`production refuses ${k}=${v}`, () => assert.throws(() => settings({ ...GOOD, [k]: v }), new RegExp(k)))
  it('a problem never prints the secret itself', () => assert.throws(() => settings({ ...GOOD, BREVO_HOOK_TOKEN: 'my-secret' }), (e: Error) => !e.message.includes('my-secret')))
  it('development needs nothing', () => { const s = settings({}); assert.deepEqual([s.live, s.domain, s.base], [false, 'laiby.example', 'http://localhost:8787']) })
})
