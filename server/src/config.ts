import type { Account } from './aws.ts'
import { PRICE, type Writer } from './laiby.ts'
import type { Model } from './writer.ts'

/** Reads the settings and refuses to start in production when one is missing or cannot work. All problems are listed at once. */
export type Settings = { writer?: Writer; /** Amazon carries the mail when this is set; otherwise Brevo sends and Mailgun receives. */ amazon?: Account; live: boolean; database: string; domain: string; base: string; mailgunKey: string; brevoKey: string; brevoHook: string; /** Lets owners connect their own domain. Optional. */ mailgunApi: string; region: 'eu' | 'us'; proxies: number; port: number; /** The one person who runs Laiby: reads the tickets and notes corrections. */ founder: string; /** Locks the secrets of the second step in the database. */ secret: string; /** Client ID of "Sign in with Google". Optional. */ google: string; /** Where errors are reported. Optional. */ sentry: string; release: string }
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/

export function settings(env: Record<string, string | undefined>): Settings {
  const live = env.NODE_ENV === 'production', bad: string[] = [], get = (k: string) => (env[k] ?? '').trim()
  const need = (k: string) => { const v = get(k); if (!v && live) bad.push(`${k} is missing`); return v }
  const domain = need('MAIL_DOMAIN').toLowerCase(), base = need('PUBLIC_URL').replace(/\/+$/, ''), database = need('DATABASE_URL'), proxies = need('PROXIES')
  // Amazon is the usual way. The older pair is asked for only when one of its keys is there and none of Amazon's.
  const key = get('AMAZON_KEY_ID'), secretKey = get('AMAZON_SECRET'), account = get('AMAZON_ACCOUNT'), zone = get('AMAZON_REGION') || 'eu-north-1', pair = !key && !secretKey && !account && !!(get('BREVO_KEY') || get('MAILGUN_SIGNING_KEY'))
  if (!pair && (live || key || secretKey || account)) for (const [k, v] of [['AMAZON_KEY_ID', key], ['AMAZON_SECRET', secretKey], ['AMAZON_ACCOUNT', account]]) if (!v) bad.push(`${k} is missing`)
  if (key && !/^[A-Z0-9]{16,40}$/.test(key)) bad.push('AMAZON_KEY_ID must be the ID of an access key, such as AKIA…')
  if (account && !/^\d{12}$/.test(account)) bad.push('AMAZON_ACCOUNT must be the 12 digits of the account, without hyphens')
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(zone)) bad.push('AMAZON_REGION must look like eu-north-1')
  const amazon = key && secretKey && account ? { key, secret: secretKey, account, region: zone } : undefined, old = (k: string) => (pair ? need(k) : get(k)), brevoHook = old('BREVO_HOOK_TOKEN')
  if (domain && !HOST.test(domain)) bad.push('MAIL_DOMAIN must be a bare domain, such as laiby.app')
  if (base && (!URL.canParse(base) || new URL(base).origin !== base)) bad.push('PUBLIC_URL must be the address of the site with nothing after it, such as https://laiby.app')
  // Without https the sign-in cookie would travel in the open.
  else if (live && base && !base.startsWith('https://')) bad.push('PUBLIC_URL must start with https://')
  if (live && database && !/^postgres(ql)?:\/\//.test(database)) bad.push('DATABASE_URL must start with postgres://')
  // Without the reports from Brevo, nobody whose mail bounces or who complains would ever be blocked.
  if (live && brevoHook && brevoHook.length < 24) bad.push('BREVO_HOOK_TOKEN must have at least 24 characters')
  if (proxies && !/^\d$/.test(proxies)) bad.push('PROXIES must be a number from 0 to 9')
  const region = (get('MAILGUN_REGION') || 'eu').toLowerCase()
  if (!['eu', 'us'].includes(region)) bad.push('MAILGUN_REGION must be eu or us')
  // Whoever runs Laiby signs in with this address and finds the tickets there. A sign-in code to our own domain would reach nobody.
  const founder = need('FOUNDER_EMAIL').toLowerCase()
  if (founder && !/^[^\s@<>,]+@[^\s@<>,]+\.[a-z]{2,}$/.test(founder)) bad.push('FOUNDER_EMAIL must be one mail address')
  if (founder && domain && (founder.endsWith('@' + domain) || founder.endsWith('.' + domain))) bad.push('FOUNDER_EMAIL must be a mailbox outside MAIL_DOMAIN')
  const secret = need('SECRET_KEY'), openai = get('OPENAI_KEY'), model = get('LAIBY_MODEL') || 'gpt-6.3-astra:low', daily = Number(get('LAIBY_DAILY_USD') || 5), google = get('GOOGLE_CLIENT_ID'), sentry = get('SENTRY_DSN')
  if (secret && secret.length < 32) bad.push('SECRET_KEY must have at least 32 characters')
  if (google && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(google)) bad.push('GOOGLE_CLIENT_ID must end in .apps.googleusercontent.com')
  if (openai && !/^sk-[\w-]{20,}$/.test(openai)) bad.push('OPENAI_KEY must be a key that starts with sk-')
  const [name, effort] = model.split(':'); if (!PRICE[name] || !['none', 'low', 'medium', 'high'].includes(effort)) bad.push('LAIBY_MODEL must be one of ' + Object.keys(PRICE).join(', ') + ', then a colon and low, medium or high')
  if (!(daily > 0 && daily <= 500)) bad.push('LAIBY_DAILY_USD must be a number of dollars, up to 500')
  if (sentry && !/^https:\/\/\w+@[\w.-]+\/\d+$/.test(sentry)) bad.push('SENTRY_DSN must look like https://key@host/number')
  const s = { ...(openai ? { writer: { key: openai, model: { name, effort } as Model, daily } } : {}), live, amazon, founder, secret: secret || 'development only', google, sentry, release: get('RELEASE') || 'dev', mailgunApi: get('MAILGUN_API_KEY'), region: region as 'eu' | 'us', database: database || get('DATA_DIR') || './data', domain: domain || 'laiby.example', port: Number(get('PORT') || 8787), mailgunKey: old('MAILGUN_SIGNING_KEY'), brevoKey: old('BREVO_KEY'), brevoHook, proxies: Number(proxies || 0) }
  if (bad.length) throw new Error(`Cannot start:\n${bad.map((b) => '  - ' + b).join('\n')}`)
  return { ...s, base: base || `http://localhost:${s.port}` }
}
