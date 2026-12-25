/** The mail itself, small: what a list, the next send and a dialog show instead of an icon. */
import { useEffect, useMemo, useRef, useState } from 'react'
import { connected } from '../data/api'
import { contentOf, useContent } from '../data/content'
import type { Campaign } from '../data/types'
import type { Block } from '../workspace/block'
import { BlockView } from '../workspace/Blocks'

/** The width the mail is drawn at before it is made smaller. */
const WIDTH = 440
const opening = (list: Block[], n: number) => { const seen = list.filter((b) => b.type !== 'subject'), light = seen.filter((b) => b.type !== 'html'); return (light.length > 1 ? light : seen).slice(0, n) }
function Sheet({ list, blocks }: { list: Block[]; blocks: number }) {
  return <span className={'sheet' + (connected ? ' asSent' : '')} inert aria-hidden="true">{opening(list, blocks).map((b, i) => <BlockView key={i} b={b} n={-1} kind={undefined} />)}</span>
}
function Read({ c, blocks }: { c: Campaign; blocks: number }) { return <Sheet list={useContent(c).list} blocks={blocks} /> }

/** Draws the mail only once it is near the screen: with a server, a sent mail is read at that moment. */
export function MailArt({ c, width, blocks = 3, cls = '' }: { c: Campaign; width: number; blocks?: number; cls?: string }) {
  const box = useRef<HTMLSpanElement>(null), [near, setNear] = useState(false)
  useEffect(() => { const o = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { setNear(true); o.disconnect() } }, { rootMargin: '200px' }); o.observe(box.current!); return () => o.disconnect() }, [])
  return <span ref={box} className={'mailArt ' + cls} style={{ '--w': width, '--k': width / WIDTH } as never}>{near && <Read c={c} blocks={blocks} />}</span>
}
/** Any list of blocks, small. */
export const Art = ({ list, width, blocks = 6 }: { list: Block[]; width: number; blocks?: number }) => <span className="mailArt" style={{ '--w': width, '--k': width / WIDTH } as never}><Sheet list={list} blocks={blocks} /></span>
/** The mail as it is now in its conversation, for the dialogs that send it. */
export function MailNow({ c, width }: { c: Campaign; width: number }) {
  const list = useMemo(() => contentOf(c), [c])
  return <span className="mailArt whole" style={{ '--w': width, '--k': width / WIDTH } as never}><Sheet list={list} blocks={12} /></span>
}

/* The brand's "parallel turn": a mail goes out along the line and a reply comes back. It runs once whenever something really happens. */
const TURNS = Array.from({ length: 9 }, (_, i) => { const r = 30 + i * 24; return `M${16 + i * 14} ${245 - r}H550a${r} ${r} 0 0 1 0 ${r * 2}H16` })
export function Turn({ beat }: { beat: number }) {
  return <svg className="turn" viewBox="0 0 810 490" aria-hidden="true">{TURNS.map((d, i) => <path key={i} d={d} />)}<path className="way" d="M100 71H550a174 174 0 0 1 0 348H16" />{beat > 0 && <path key={beat} className="run" pathLength={1} d="M100 71H550a174 174 0 0 1 0 348H16" />}</svg>
}
