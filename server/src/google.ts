/** Reads the token of "Sign in with Google". Only Google's own signature, for our site, for this browser, counts. */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose'

export type GooglePerson = { sub: string; email: string; name: string; /** Google itself runs this mailbox, so its word about the address is enough. */ sure: boolean }
export type Google = (token: string, nonce: string, now: Date) => Promise<GooglePerson | undefined>
export const google = (client: string, keys: JWTVerifyGetKey = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'))): Google => async (token, nonce, now) => {
  if (!nonce || token.length > 8000) return
  try {
    const { payload: p } = await jwtVerify(token, keys, { issuer: ['https://accounts.google.com', 'accounts.google.com'], audience: client, algorithms: ['RS256'], currentDate: now, clockTolerance: 30, maxTokenAge: 3600, requiredClaims: ['sub', 'exp', 'iat', 'email', 'nonce'] })
    if (p.nonce !== nonce || p.email_verified !== true || typeof p.email !== 'string' || !p.sub) return
    const email = p.email.toLowerCase()
    return { sub: p.sub, email, name: typeof p.name === 'string' ? p.name.slice(0, 80) : '', sure: email.endsWith('@gmail.com') || typeof p.hd === 'string' }
  } catch (e) { if (/fetch|timed out|Expected 200/i.test((e as Error).message)) throw e; return }
}
