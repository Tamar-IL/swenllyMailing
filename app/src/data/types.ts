import type { Allowance, Writes } from './plans'
import type { Me } from './roles'
import type { Block } from '../workspace/model'
import type { OwnDomain } from './domain'
import type { FileRequest, SharedFile } from './files'
import type { Join } from './join'
import type { OwnField, SavedView } from './table'
import type { Pause } from './opening'
import type { Trashed } from './trash'

/** Who added a record, and who changed it last. Ids; `Db.names` says whose. */
export type Made = { by?: string; edited?: { at: string; by?: string } }
/** active: receives mail. removed: asked to leave, or taken off by the owner. blocked: hard bounce or complaint. */
export type SubscriberStatus = 'active' | 'removed' | 'blocked'
export type Source = 'mail' | 'form' | 'import' | 'manual'
/** What the person asked, or what the owner declared. This is the record that shows consent. */
type Proof = { request: { at: string; text: string } }
/** `past` keeps the proof for addresses this person used before. It is never overwritten. */
export type Consent = Proof & { past?: (Proof & { email: string })[] }
export type Subscriber = {
  id: string; email: string; name: string; status: SubscriberStatus; groups: string[]; source: Source; joined: string
  /** The business's own fields, by field id. */ extra?: Record<string, string>
  /** A picture. With a server its id there, in the demo the picture itself. */ face?: string
  consent: Consent; ended?: { at: string; reason: string; /** The studio took them off; they did not ask to leave. */ mine?: true }
} & Made
export type Group = { id: string; name: string; join: Join } & Made
/** `handle` is the studio's own part of every join address. `join` is the reply to its main address. */
export type Studio = { name: string; handle: string; domain: string; join: Join; /** Our own domain, which always works, and the studio's, when there is one. */ home?: string; own?: OwnDomain; /** The signed-in owner's address. */ owner?: string; /** What a new business may still send today. */ room?: { day: number; left: number }; /** Why mail to many was stopped. */ paused?: Pause; /** The package and what is used of it. Without one, nothing is limited. */ plan?: Allowance; /** Laiby really writes, and how many requests are left this month. */ writes?: Writes }
/** A mail to a join address that did not add anyone, because the sender could not be verified. The owner decides. */
export type Held = { id: string; email: string; name: string; group: string; at: string; text: string; reason: string }
export type Results = { sent: number; delivered: number; bounced: number; replies: number; removed: number; complaints: number; /** With a server: how many left already. Reports of delivery follow. */ out?: number }
export type Campaign = {
  id: string; title: string; status: 'draft' | 'scheduled' | 'sending' | 'sent'; archived?: boolean
  /** Group id, 'all' for every active subscriber, or '' when it must be chosen again. */
  audience: string; /** The name of a group that was deleted after the send. */ audienceName?: string; at?: string; updated: string
  /** The workspace conversation it came from. `content` is frozen when the owner schedules or sends. */
  docId?: number; content?: Block[]; results?: Results
  /** With a server: it is kept there, and a sent mail's content is read only when it is opened. */
  stored?: true; subject?: string
  /** Ids of the people it was sent to, fixed when the send starts. */
  to?: string[]
  /** The time that passed without a send, so the owner must choose a new one. */
  missed?: string
  /** Passed on to whoever may send, or returned for a correction. */
  hand?: Hand
  /** With a server: how many times the draft was saved, and what is written in it now. `content` stays what was approved. */
  rev?: number; doc?: Block[]; /** A form or a flow. Kept like a draft, and never sent. */ kind?: 'flow' | 'form'
} & Made
export type Hand = { at: string; by?: string; note?: string; back?: true }
export type Db = { studio: Studio; held: Held[]; subscribers: Subscriber[]; groups: Group[]; campaigns: Campaign[]; files: SharedFile[]; requests: FileRequest[]; fields?: OwnField[]; views?: SavedView[]; /** DEMO only: marks of addresses that were erased on request. */ forgotten?: string[]; /** Forms and flows. With a server only. */ pieces?: Campaign[]; /** Deleted in the last 30 days. */ trash?: Trashed[]; names?: Record<string, string>; /** Whether this server can connect a domain. */ canConnect?: boolean; /** Who is signed in, and what they may do. */ me?: Me }

/** The seam to the server. The demo ships MockRepository; production supplies one backed by the API. */
export interface Repository { readonly mock: boolean; load(): Promise<Db>; save(db: Db): Promise<void>; reset(): void }
