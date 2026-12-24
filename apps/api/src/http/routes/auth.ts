/**
 * apps/api/src/http/routes/auth.ts — sign in, sign out, and the link-free reset (§7.1, A9).
 *
 * Two response rules run through every handler here and they are the reason the file is boring:
 *
 *  - **No enumeration.** `POST /api/auth/login` answers the same 401 for an unknown address, a
 *    wrong password, a disabled account and a locked one. `POST /api/auth/reset/request` answers
 *    the same 200 whether or not the address exists. The owner's login address in this market IS
 *    their business address; a form that confirms which addresses are customers is a lead list.
 *
 *  - **The code never leaves the server.** `requestPasswordReset` returns the plaintext code so
 *    it can be queued for delivery, and that value goes into the mail job and nowhere else — not
 *    into the response, not into a log line, not into the audit detail.
 *
 * There is a per-IP gate in front of login, in addition to the per-account lockout in
 * `domain/auth/login.ts`, because the two defend different things: the lockout stops a thousand
 * guesses at one account, and the IP gate stops one guess at a thousand accounts.
 */
import type { PublicRoute, PublicCtx } from '../kernel.ts';
import { badRequest, HttpError } from '../kernel.ts';
import {
  confirmPasswordReset, login, requestPasswordReset, RESET_REQUEST_MIN_INTERVAL_SECONDS,
} from '../../domain/auth/login.ts';
import { revokeSession } from '../../domain/auth/identity.ts';
import { audit } from '../../domain/audit/log.ts';
import { sessionKey } from '../../lib/secrets.ts';
import {
  clearSessionCookieHeader, csrfTokenFor, readCookie, sessionCookieHeader, SESSION_COOKIE,
} from '../cookies.ts';
import { createIpGate, type IpGate } from '../ipGate.ts';

const SESSION_MAX_AGE_SECONDS = 14 * 86_400;

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Per-IP gates, scoped to the APPLICATION INSTANCE rather than to the module.
 *
 * `config` is frozen and unique per `createApp`, so a WeakMap keyed on it gives each application
 * its own counters and lets them be collected with it. A module-level singleton would be shared
 * by every app in the process — which in the test suite means one file's login attempts
 * throttling another's, i.e. an order-dependent test suite, i.e. exactly the class of hidden
 * global state that makes a failure impossible to reproduce alone.
 *
 * The limits: generous enough that a shared office NAT does not lock a real customer out,
 * tight enough that address enumeration is not a background job. The gate that actually stops a
 * targeted guess is the per-ACCOUNT lockout in Postgres (`users.locked_until`), which is global
 * and survives a restart; this one is breadth, not depth.
 */
const GATE_WINDOW_MS = 15 * 60_000;
const LOGIN_ATTEMPTS_PER_IP = 20;
const RESET_ATTEMPTS_PER_IP = 20;

const gatesByConfig = new WeakMap<object, { login: IpGate; reset: IpGate }>();

function gatesFor(ctx: PublicCtx): { login: IpGate; reset: IpGate } {
  const key = ctx.deps.config as unknown as object;
  let gates = gatesByConfig.get(key);
  if (!gates) {
    gates = {
      login: createIpGate({ limit: LOGIN_ATTEMPTS_PER_IP, windowMs: GATE_WINDOW_MS }),
      reset: createIpGate({ limit: RESET_ATTEMPTS_PER_IP, windowMs: GATE_WINDOW_MS }),
    };
    gatesByConfig.set(key, gates);
  }
  return gates;
}

const clientIp = (ctx: PublicCtx): string => ctx.request.ip ?? 'unknown';

export const AUTH_ROUTES: readonly PublicRoute[] = [
  {
    method: 'POST', url: '/api/auth/login', auth: 'public',
    handler: async (ctx) => {
      const email = text(ctx.body['email']).trim();
      const password = text(ctx.body['password']);
      if (email === '' || password === '') throw badRequest('email and password are required');

      if (!gatesFor(ctx).login.allow(clientIp(ctx), ctx.now)) {
        throw new HttpError(429, 'too_many_attempts', 'too many sign-in attempts from this address');
      }

      const result = await login(ctx.deps.db, ctx.deps.clock, {
        email, password, ip: clientIp(ctx),
        userAgent: text(ctx.request.headers['user-agent']),
      });

      if (!result.ok) {
        // `no_tenant` is a real, different state (an account with no active tenant), but it is
        // answered identically: telling an attacker "correct password, wrong tenant" would
        // confirm the credential.
        throw new HttpError(401, 'invalid_credentials', 'invalid credentials');
      }

      gatesFor(ctx).login.refund(clientIp(ctx));
      const key = sessionKey(result.sessionId);
      ctx.reply.header('set-cookie',
        sessionCookieHeader(ctx.deps.config, result.sessionId, SESSION_MAX_AGE_SECONDS));
      return { ok: true, csrfToken: csrfTokenFor(key, ctx.deps.config.sessionSecret, result.tenantId) };
    },
  },

  {
    method: 'POST', url: '/api/auth/logout', auth: 'public',
    handler: async (ctx) => {
      // Public rather than session-gated on purpose: signing out must succeed even when the
      // session is already dead, so an owner is never stuck holding a cookie they cannot clear.
      const raw = readCookie(ctx.request.headers.cookie, SESSION_COOKIE(ctx.deps.config));
      if (raw) {
        const key = sessionKey(raw);
        await revokeSession(ctx.deps.db, key, ctx.now);
        if (ctx.principal) {
          await ctx.deps.db.withSystem((tx) => audit(tx, {
            tenantId: ctx.principal!.tenantId, action: 'auth.logout', decision: 'accepted',
            actorType: 'user', actorUserId: ctx.principal!.user.id,
            actorEmail: ctx.principal!.user.email, detail: {},
          }));
        }
      }
      ctx.reply.header('set-cookie', clearSessionCookieHeader(ctx.deps.config));
      return { ok: true };
    },
  },

  {
    method: 'POST', url: '/api/auth/reset/request', auth: 'public',
    handler: async (ctx) => {
      const email = text(ctx.body['email']).trim();
      if (email === '') throw badRequest('email is required');

      // The gate answers 200 like everything else on this route: a 429 here would tell a prober
      // which addresses are worth retrying.
      if (!gatesFor(ctx).reset.allow(clientIp(ctx), ctx.now)) return acceptedResponse();

      const issued = await requestPasswordReset(ctx.deps.db, ctx.deps.clock, email);
      if (!issued.issued) return acceptedResponse();

      // The code exists only here and in the job payload it is about to enter. It is never
      // returned, logged, or audited (see `sendDashboardMail.ts` for how the payload is scrubbed).
      await ctx.deps.queue.enqueueStandalone({
        kind: 'send_dashboard_mail',
        payload: {
          templateId: 'password_reset_code', to: issued.email,
          at: ctx.now.toISOString(), code: issued.code,
        },
        maxAttempts: 2,
      });
      return acceptedResponse();
    },
  },

  {
    method: 'POST', url: '/api/auth/reset/confirm', auth: 'public',
    handler: async (ctx) => {
      const email = text(ctx.body['email']).trim();
      const code = text(ctx.body['code']).trim();
      const newPassword = text(ctx.body['newPassword']);
      if (email === '' || code === '' || newPassword === '') {
        throw badRequest('email, code and newPassword are required');
      }
      if (!gatesFor(ctx).reset.allow(clientIp(ctx), ctx.now)) {
        throw new HttpError(429, 'too_many_attempts', 'too many attempts from this address');
      }

      const result = await confirmPasswordReset(ctx.deps.db, ctx.deps.clock, { email, code, newPassword });
      if (!result.ok) {
        // `weak_password` is safe to distinguish — it is a fact about what the CALLER typed, not
        // about what exists on the server, so it leaks nothing and telling them is the only way
        // they can fix it.
        if (result.reason === 'weak_password') {
          throw new HttpError(400, 'weak_password', 'the new password is too short');
        }
        throw new HttpError(400, 'invalid_code', 'that code is not valid');
      }
      // Every session was revoked, this one included: the owner signs in with the new password.
      ctx.reply.header('set-cookie', clearSessionCookieHeader(ctx.deps.config));
      return { ok: true };
    },
  },
];

/** The one response every reset request gets, whatever happened. */
const acceptedResponse = () => ({
  ok: true,
  /** So the UI can say "check your mail; the code is good for N minutes" without a second call. */
  minIntervalSeconds: RESET_REQUEST_MIN_INTERVAL_SECONDS,
});
