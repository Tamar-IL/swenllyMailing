import type { Block } from '../workspace/model'

/** active: confirmed. pending: waiting for a "כן" reply. removed: asked to leave. blocked: hard bounce or complaint. */
export type SubscriberStatus = 'active' | 'pending' | 'removed' | 'blocked'
export type Source = 'mail' | 'form' | 'import' | 'manual'
type Proof = { request: { at: string; text: string }; confirm?: { at: string; text: string } }
/** `past` keeps the proof for addresses this person used before. It is never overwritten. */
export type Consent = Proof & { past?: (Proof & { email: string })[] }
export type Subscriber = {
  id: string; email: string; name: string; status: SubscriberStatus; groups: string[]; source: Source; joined: string
  consent: Consent; ended?: { at: string; reason: string }
}
export type Group = { id: string; name: string }
export type Results = { sent: number; delivered: number; bounced: number; replies: number; removed: number; complaints: number }
export type Campaign = {
  id: string; title: string; status: 'draft' | 'scheduled' | 'sending' | 'sent'; archived?: boolean
  /** Group id, 'all' for every confirmed subscriber, or '' when it must be chosen again. */
  audience: string; /** The name of a group that was deleted after the send. */ audienceName?: string; at?: string; updated: string
  /** The workspace conversation it came from. `content` is frozen when the owner schedules or sends. */
  docId?: number; content?: Block[]; results?: Results
  /** Ids of the people it was sent to, fixed when the send starts. */
  to?: string[]
  /** The time that passed without a send, so the owner must choose a new one. */
  missed?: string
}
export type Db = { subscribers: Subscriber[]; groups: Group[]; campaigns: Campaign[] }

/** The seam to the server. The demo ships MockRepository; production supplies one backed by the API. */
export interface Repository { readonly mock: boolean; load(): Promise<Db>; save(db: Db): Promise<void>; reset(): void }
