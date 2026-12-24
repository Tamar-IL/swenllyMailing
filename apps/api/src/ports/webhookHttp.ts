/**
 * apps/api/src/ports/webhookHttp.ts — one POST to an address an owner chose. Never throws for what the other side did.
 *
 * `error` is a closed list: it is stored, and shown to the owner. Nothing the other server said is kept: not its body, not its
 * headers, not its error text.
 */
export type WebhookHttpError =
  | 'address_not_allowed' | 'dns_failed' | 'connection_failed' | 'tls_failed' | 'timeout' | 'redirect' | 'http_error';
export type WebhookHttpResult = { status: number | null; error: WebhookHttpError | null; durationMs: number };

export interface WebhookHttpPort {
  post(request: { url: string; headers: Record<string, string>; body: string }): Promise<WebhookHttpResult>;
}
