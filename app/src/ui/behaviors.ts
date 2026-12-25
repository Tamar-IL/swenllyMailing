/** Document-level behaviours ported from the approved prototype: tooltip and thin scroll thumbs.
    Both are delegated, so new screens get them without wiring. */

const isMac = navigator.platform.includes('Mac')
const KEYS: Record<string, string> = { 'חיפוש בשיחות': isMac ? '⌘ K' : 'Ctrl K', 'שליחת בקשה': 'Enter', 'סגירה': 'Esc' }

export function installTooltip() {
  const tip = document.createElement('div')
  tip.id = 'laibyHint'; tip.hidden = true; tip.setAttribute('role', 'tooltip'); tip.setAttribute('popover', 'manual')
  document.body.append(tip)
  let owner: HTMLElement | null = null, delay = 0, expiry = 0, press: { x: number; y: number; id: number } | null = null, blocked: HTMLElement | null = null, shownAt = 0
  const anchor = (e: Event) => (e.target as Element).closest?.<HTMLElement>('[data-tip],button[aria-label]') ?? null
  const hide = () => {
    if (owner && !tip.hidden) shownAt = performance.now()
    clearTimeout(delay); clearTimeout(expiry)
    if (owner?.getAttribute('aria-describedby') === tip.id) owner.removeAttribute('aria-describedby')
    if (!tip.hidden) tip.hidePopover()
    tip.hidden = true; owner = null; press = null
  }
  const reveal = (el: HTMLElement) => {
    if (!el.isConnected || !el.offsetWidth || el !== owner) return hide()
    const caption = el.dataset.tip || el.getAttribute('aria-label')
    if (!caption) return hide()
    const r = el.getBoundingClientRect(), mid = r.x + r.width / 2, txt = document.createElement('span')
    txt.textContent = caption; tip.replaceChildren(txt)
    const key = KEYS[caption]
    if (key) { const k = document.createElement('kbd'); k.textContent = key; tip.append(k) }
    if (caption !== el.getAttribute('aria-label') || key) el.setAttribute('aria-describedby', tip.id)
    tip.hidden = false; tip.showPopover()
    const w = tip.offsetWidth, h = tip.offsetHeight, above = r.top > h + 15, x = Math.max(9, Math.min(innerWidth - w - 9, mid - w / 2))
    const y = el.matches('.divider') ? innerHeight * .45 : above ? r.top - h - 9 : r.bottom + 9
    tip.style.left = x + 'px'; tip.style.top = Math.max(6, Math.min(innerHeight - h - 8, y)) + 'px'
    tip.style.setProperty('--pointer', Math.max(12, Math.min(w - 12, mid - x)) + 'px')
    tip.dataset.place = above ? 'above' : 'below'
  }
  const plan = (el: HTMLElement | null, ms: number) => {
    hide()
    if (!el || (el as HTMLButtonElement).disabled) return
    // Text that is fully visible needs no tooltip. Mark truncating labels with data-tip-overflow.
    if (el.hasAttribute('data-tip-overflow')) { const s = el.querySelector('span') ?? el; if (s.scrollWidth <= s.clientWidth) return }
    if (el.textContent?.trim() === el.dataset.tip && !el.matches('.formatLine button')) return
    owner = el; delay = window.setTimeout(() => reveal(el), ms)
  }
  const on = <K extends keyof DocumentEventMap>(t: K, f: (e: DocumentEventMap[K]) => void) => document.addEventListener(t, f, true)
  on('pointerover', (e) => { if (e.pointerType !== 'mouse' || e.buttons) return; const el = anchor(e); if (el && el !== owner) plan(el, shownAt && performance.now() - shownAt < 360 ? 85 : 345) })
  on('pointerout', (e) => { if (e.pointerType === 'mouse' && owner && owner === anchor(e) && !owner.contains(e.relatedTarget as Node)) hide() })
  on('focusin', (e) => { const el = anchor(e); if (el?.matches(':focus-visible') && !press) plan(el, 160) })
  on('focusout', (e) => { if (owner === e.target) hide() })
  on('pointerdown', (e) => {
    hide(); blocked = null
    const el = anchor(e)
    if (!el || e.pointerType === 'mouse' || el.matches('.divider,.mover')) return
    plan(el, 440)
    if (owner) press = { x: e.clientX, y: e.clientY, id: e.pointerId }
  })
  on('pointermove', (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) hide() })
  on('pointerup', (e) => {
    if (!press || e.pointerId !== press.id) return
    press = null
    if (tip.hidden) return hide()
    blocked = owner; expiry = window.setTimeout(hide, 1700)
  })
  window.addEventListener('click', (e) => {
    if (blocked?.contains(e.target as Node) && e.detail !== 0) { e.preventDefault(); e.stopImmediatePropagation(); blocked = null; return }
    hide()
  }, true)
  on('contextmenu', (e) => { if (press || blocked?.contains(e.target as Node)) e.preventDefault() })
  window.addEventListener('keydown', (e) => { if (!tip.hidden && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation() } hide() }, true)
  on('pointercancel', hide); on('scroll', hide)
  window.addEventListener('blur', hide); window.addEventListener('resize', hide)
  new MutationObserver(() => { if (owner && !owner.isConnected) hide() }).observe(document.body, { childList: true, subtree: true })
}

const SCROLLERS = 'aside .list,.messages,.canvas,.sBody,#hits,#blockShelf,#vList,#vPreview,[data-scroll]'
const bars = new Map<HTMLElement, HTMLElement>()
const afterLayout = new Set<() => void>()
/** Runs after any DOM or scroll change, once per frame. Used by the block toolbar to follow its block. */
export const onLayout = (f: () => void) => { afterLayout.add(f); return () => void afterLayout.delete(f) }

function refresh() {
  afterLayout.forEach((f) => f())
  for (const [el, b] of bars) if (!el.isConnected || !b.isConnected) { b.remove(); bars.delete(el) }
  document.querySelectorAll<HTMLElement>(SCROLLERS).forEach((el) => {
    let b = bars.get(el)
    if (!b) {
      const bar = b = document.createElement('div')
      bar.className = 'thumbOnly'; bar.ariaHidden = 'true'
      ;(el.closest('dialog') ?? document.body).append(bar); bars.set(el, bar)
      bar.onpointerdown = (e) => {
        e.preventDefault(); const y = e.clientY, top = el.scrollTop; bar.setPointerCapture(e.pointerId)
        bar.onpointermove = (m) => { el.scrollTop = top + (m.clientY - y) * (el.scrollHeight - el.clientHeight) / Math.max(1, el.clientHeight - bar.offsetHeight - 6) }
        bar.onlostpointercapture = () => { bar.onpointermove = null }
      }
      bar.addEventListener('wheel', (e) => { el.scrollTop += e.deltaY; e.preventDefault() }, { passive: false })
    }
    const r = el.getBoundingClientRect(), h = el.clientHeight, full = el.scrollHeight, set = (k: 'display' | 'height' | 'top' | 'left', v: string) => { if (b!.style[k] !== v) b!.style[k] = v }
    if (!h || full <= h + 1 || !r.width || getComputedStyle(el).overflowY === 'visible') return set('display', 'none')
    set('display', '')
    const size = Math.max(23, (h - 6) * h / full), p = (h - size - 6) * el.scrollTop / (full - h), d = el.closest('dialog')
    const inside = d && getComputedStyle(b).position === 'absolute' ? d.getBoundingClientRect() : null
    set('height', size + 'px'); set('top', r.top + 3 + p - (inside?.top ?? 0) + 'px'); set('left', r.left - (inside?.left ?? 0) + 'px')
  })
}
let queued = false
export function refreshSoon() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; refresh() }) } }
export function installScrollThumbs() {
  document.addEventListener('scroll', refreshSoon, true)
  window.addEventListener('resize', refreshSoon)
  document.addEventListener('pointermove', (e) => { if (e.buttons) refreshSoon() })
  new MutationObserver((list) => { if (list.some((m) => !(m.target as Element).classList?.contains('thumbOnly'))) refreshSoon() })
    .observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'open'] })
  void document.fonts.ready.then(refreshSoon)
}
