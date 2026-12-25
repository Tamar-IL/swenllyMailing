import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { useEffect, useId, useRef } from 'react'
import { BRAND, LINE, type IconName } from './icons'

export function Icon({ name }: { name: IconName }) {
  const line = (LINE as Record<string, string>)[name]
  if (line) return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={line} /></svg>
  const brand = BRAND[name]
  return (
    <svg className="ico" aria-hidden="true" viewBox="0 0 24 24">
      <path d={brand.d} strokeWidth="1.7" strokeLinejoin="miter" strokeLinecap="butt" />
      {brand.fill && <path d={brand.fill} fill="currentColor" stroke="none" />}
    </svg>
  )
}

type BtnProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> & { icon?: IconName; cls?: string; tip?: string; children?: ReactNode }

/** Text button. Variant is a class: dark (one per view), line, red, danger, or none. */
export function Button({ icon, cls = '', tip, children, type = 'button', ...rest }: BtnProps) {
  return <button type={type} className={cls || undefined} data-tip={tip} {...rest}>{icon && <Icon name={icon} />}{children}</button>
}

/** Icon-only button. The label is required: it is both the accessible name and the tooltip. */
export function IconButton({ label, icon, cls = '', children, type = 'button', ...rest }: BtnProps & { label: string; icon: IconName }) {
  return <button type={type} className={cls || undefined} aria-label={label} data-tip={label} {...rest}><Icon name={icon} />{children}</button>
}

/** Laiby's mark, drawn as woven strips. It animates only while Laiby is working or greeting. */
export function Signature() {
  const id = 'sig' + useId().replace(/\W/g, '')
  return (
    <span className="sig" aria-hidden="true">
      <svg viewBox="0 0 724 590">
        <defs><clipPath id={id}><path d="M76 0H430C613 0 724 121 724 295S613 590 430 590H58L132 456H405C495 456 565 384 565 295S495 134 405 134H0Z" /></clipPath></defs>
        <g clipPath={`url(#${id})`}>{Array.from({ length: 13 }, (_, i) => <rect key={i} x="0" y={i * 46} width="724" height="47" style={{ '--i': i } as never} />)}</g>
      </svg>
    </span>
  )
}

export const Logo = () => <div className="logo" role="img" aria-label="Laiby" />

/** A number that ticks when it changes while the owner is looking. It never moves on first sight. */
export function Count({ n }: { n: number }) {
  const was = useRef(n), changed = was.current !== n
  useEffect(() => { was.current = n }, [n])
  return <span key={n} className={'num' + (changed ? (n > was.current ? ' up' : ' down') : '')}>{n.toLocaleString('he-IL')}</span>
}
