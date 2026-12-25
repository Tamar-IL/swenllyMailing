import type { Block } from '../workspace/model'

/** active: confirmed. pending: waiting for a "כן" reply. removed: asked to leave. blocked: hard bounce or complaint. */
export type SubscriberStatus = 'active' | 'pending' | 'removed' | 'blocked'
export type Source = 'mail' | 'form' | 'import' | 'manual'
export type Consent = { request: { at: string; text: string }; confirm?: { at: string; text: string } }
export type Subscriber = {
  id: string; email: string; name: string; status: SubscriberStatus; groups: string[]; source: Source; joined: string
  consent: Consent; ended?: { at: string; reason: string }
}
export type Group = { id: string; name: string }
export type Results = { sent: number; delivered: number; bounced: number; replies: number; removed: number; complaints: number }
export type Campaign = {
  id: string; title: string; status: 'draft' | 'scheduled' | 'sending' | 'sent'; archived?: boolean
  /** Group id, or 'all' for every confirmed subscriber. */
  audience: string; at?: string; updated: string
  /** Drafts and scheduled mail point at a workspace conversation; sent mail is a frozen copy. */
  docId?: number; content?: Block[]; results?: Results
}
export type Db = { subscribers: Subscriber[]; groups: Group[]; campaigns: Campaign[] }

/** The seam to the server. The demo ships MockRepository; production supplies one backed by the API. */
export interface Repository { readonly mock: boolean; load(): Promise<Db>; save(db: Db): Promise<void>; reset(): void }
