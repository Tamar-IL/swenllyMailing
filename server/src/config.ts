/** Reads the settings and refuses to start in production when one is missing or cannot work. All problems are listed at once. */
export type Settings = { live: boolean; database: string; domain: string; base: string; mailgunKey: string; brevoKey: string; brevoHook: string; /** Lets owners connect their own domain. Optional. */ mailgunApi: string; region: 'eu' | 'us'; proxies: number; port: number; /** Where messages to support go. */ support: string; /** The one person who may note corrections. */ founder: string; /** Locks the secrets of the second step in the database. */ secret: string; /** Client ID of "Sign in with Google". Optional. */ google: string; /** Where errors are reported. Optional. */ sentry: string; release: string }
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/

export function settings(env: Record<string, string | undefined>): Settings {
  const live = env.NODE_ENV === 'production', bad: string[] = [], get = (k: string) => (env[k] ?? '').trim()
  const need = (k: string) => { const v = get(k); if (!v && live) bad.push(`${k} is missing`); return v }
  const domain = need('MAIL_DOMAIN').toLowerCase(), base = need('PUBLIC_URL').replace(/\/+$/, ''), database = need('DATABASE_URL'), brevoHook = need('BREVO_HOOK_TOKEN'), proxies = need('PROXIES')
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
  const support = get('SUPPORT_EMAIL').toLowerCase()
  if (support && !/^[^\s@<>,]+@[^\s@<>,]+\.[a-z]{2,}$/.test(support)) bad.push('SUPPORT_EMAIL must be one mail address')
  const founder = get('FOUNDER_EMAIL').toLowerCase()
  if (founder && !/^[^\s@<>,]+@[^\s@<>,]+\.[a-z]{2,}$/.test(founder)) bad.push('FOUNDER_EMAIL must be one mail address')
  const secret = need('SECRET_KEY'), google = get('GOOGLE_CLIENT_ID'), sentry = get('SENTRY_DSN')
  if (secret && secret.length < 32) bad.push('SECRET_KEY must have at least 32 characters')
  if (google && !/^[\w-]+\.apps\.googleusercontent\.com$/.test(google)) bad.push('GOOGLE_CLIENT_ID must end in .apps.googleusercontent.com')
  if (sentry && !/^https:\/\/\w+@[\w.-]+\/\d+$/.test(sentry)) bad.push('SENTRY_DSN must look like https://key@host/number')
  const s = { live, founder, secret: secret || 'development only', google, sentry, release: get('RELEASE') || 'dev', support: support || `support@${domain || 'laiby.example'}`, mailgunApi: get('MAILGUN_API_KEY'), region: region as 'eu' | 'us', database: database || get('DATA_DIR') || './data', domain: domain || 'laiby.example', port: Number(get('PORT') || 8787), mailgunKey: need('MAILGUN_SIGNING_KEY'), brevoKey: need('BREVO_KEY'), brevoHook, proxies: Number(proxies || 0) }
  if (bad.length) throw new Error(`Cannot start:\n${bad.map((b) => '  - ' + b).join('\n')}`)
  return { ...s, base: base || `http://localhost:${s.port}` }
}
