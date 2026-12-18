/**
 * apps/api/src/lib/logger.ts — structured logging with correlation, and PII kept out of it.
 *
 * Architecture §1: "Pino, JSON, with a redaction list for email addresses and raw message
 * bodies. Structured audit is a product requirement (AC-F7); logs must not become a second,
 * unretained copy of the PII."
 *
 * That last clause is the load-bearing one. `consent_records` and `inbound_messages` are on
 * retention clocks (data model §6); a log line carrying the same address and the same raw body
 * would silently defeat both. So:
 *
 *   - `redact` censors the obvious field names wherever they appear in a log object;
 *   - `emailFor(addr)` is the ONLY sanctioned way to put a sender into a log line — it emits a
 *     sha256 handle plus the bare domain, which is enough to correlate an abuse pattern and not
 *     enough to be a copy of the list.
 *
 * Correlation ids travel on child loggers, never as free-text in the message: `requestId` for one
 * HTTP request, `inboundMessageId` for one inbound message across the async pipeline, `jobId`
 * for one job attempt, and `tenantId` everywhere it is known.
 */
import { pino, type Logger as PinoLogger } from 'pino';
import { hashEmail } from './ids.ts';

export type Logger = PinoLogger;

export type LogContext = {
  requestId?: string;
  tenantId?: string | null;
  inboundMessageId?: string | null;
  jobId?: string | number | null;
  jobKind?: string;
  [key: string]: unknown;
};

/**
 * Field names that must never reach a log sink in plaintext. Pino's `redact` matches by path,
 * so every one is listed both at the root and one level down — the two shapes we actually log.
 */
const REDACTED_FIELDS = [
  'email', 'from', 'fromAddress', 'to', 'recipient', 'recipientEmail', 'address', 'sender',
  'ownerEmail', 'requesterEmail', 'subject', 'body', 'textBody', 'strippedText', 'rawBody',
  'raw', 'authRaw', 'password', 'token', 'confirmToken', 'unsubscribeToken', 'signature',
  'apiKey', 'secret', 'OPENAI_API_KEY', 'openaiApiKey',
  // R18-5 / H5: OAuth credentials. Neither the Drive connect path nor the adapters log these today;
  // the entry is the guard for the day one does.
  'accessToken', 'refreshToken', 'access_token', 'refresh_token', 'id_token',
  // R21-4 / AS-04: AWS credentials, in the env-var spelling (a logged slice of the environment) and the
  // SDK's own field names (a logged client config or credentials object).
  'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  'accessKeyId', 'secretAccessKey', 'sessionToken',
  // The names `config.outbound` carries them under (`awsAccessKeyId` / `awsSecretAccessKey`).
  'awsAccessKeyId', 'awsSecretAccessKey',
];

const redactPaths = [
  ...REDACTED_FIELDS,
  ...REDACTED_FIELDS.map((f) => `*.${f}`),
  ...REDACTED_FIELDS.map((f) => `*.*.${f}`),
  ...REDACTED_FIELDS.map((f) => `*.*.*.${f}`),
  'req.headers.authorization',
  'req.headers.cookie',
];

export type LoggerConfig = {
  level?: string;
  /** `pretty` is never used in production; JSON is the only shipped format. */
  pretty?: boolean;
  /** Test sink: when given, every line is pushed here instead of stdout. */
  sink?: (line: Record<string, unknown>) => void;
  base?: Record<string, unknown>;
};

export function createLogger(config: LoggerConfig = {}): Logger {
  const options = {
    level: config.level ?? 'info',
    base: config.base ?? {},
    redact: { paths: redactPaths, censor: '[redacted]' },
    formatters: { level: (label: string) => ({ level: label }) },
  };

  if (config.sink) {
    const sink = config.sink;
    return pino(options, {
      write(line: string) {
        try { sink(JSON.parse(line) as Record<string, unknown>); } catch { /* never break on a log */ }
      },
    });
  }
  return pino(options);
}

/** A logger that discards everything. The default in tests that do not assert on logs. */
export const silentLogger = (): Logger => pino({ level: 'silent' });

/**
 * The only sanctioned representation of an email address in a log line: a stable handle for
 * correlation plus the bare domain for abuse triage. Never the local part.
 */
export function emailFor(address: string | null | undefined): { emailHash: string; emailDomain: string } | null {
  if (!address) return null;
  const at = address.lastIndexOf('@');
  return {
    emailHash: hashEmail(address).slice(0, 16),
    emailDomain: at === -1 ? 'invalid' : address.slice(at + 1).toLowerCase(),
  };
}

export const withContext = (logger: Logger, ctx: LogContext): Logger => logger.child(ctx);
