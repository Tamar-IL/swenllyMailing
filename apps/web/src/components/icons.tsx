/**
 * apps/web/src/components/icons.tsx — every icon in the product, as inline SVG.
 *
 * Visual §10: **one family, self-hosted, never an icon font and never a CDN.** Two reasons, and
 * the second is the one people forget:
 *
 *   - a CDN is a third-party domain that NetFree/Rimon may not whitelist (founder question F5),
 *     the same lesson as the typeface and as `docs/lessons.md` row 4;
 *   - **an icon font does not embed in a printed PDF.** The consent certificate is printed and
 *     handed to a third party (§2.3, visual §7); an icon that prints as a hollow box on the one
 *     document whose job is to be believed would be a real defect.
 *
 * Geometry per §10: 20px render, `stroke-width: 1.75`, `stroke: currentColor`, **line only** — no
 * filled, duotone or two-tone icons, no colour except where the icon IS a status glyph.
 *
 * MIRRORING (§3.4). There is no blanket `[dir="rtl"] svg { transform: scaleX(-1) }` here, on
 * purpose: that rule is how a checkmark ends up backwards. Direction-carrying icons opt in with
 * `.icon-mirror`; a checkmark, a shield, a clock, an envelope, a printer and a magnifier are
 * symbols, not arrows, and never mirror.
 */
import type { ReactNode } from 'react';

export type IconProps = {
  size?: number;
  className?: string;
  /**
   * An icon that carries meaning ON ITS OWN needs a label. §10: every icon that conveys meaning
   * has a text label beside it, and there are no icon-only controls except the copy button and
   * the kebab — both of which carry an `aria-label` on the BUTTON, so the svg stays decorative.
   */
  title?: string;
};

function Svg({ size = 20, className, title, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
      className={className}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      focusable="false"
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

// ---- navigation ------------------------------------------------------------------------------
export const IconHome = (p: IconProps) => (
  <Svg {...p}><path d="M3 10.5 12 3l9 7.5" /><path d="M5.5 9.5V21h13V9.5" /><path d="M10 21v-6h4v6" /></Svg>
);
export const IconUsers = (p: IconProps) => (
  <Svg {...p}><circle cx="9" cy="8" r="3.2" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
    <path d="M16 5.6a3.2 3.2 0 0 1 0 5.8" /><path d="M17.5 14.4A6.5 6.5 0 0 1 21.5 20" /></Svg>
);
export const IconPerson = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="8" r="3.5" /><path d="M5 20a7 7 0 0 1 14 0" /></Svg>
);
export const IconMegaphone = (p: IconProps) => (
  <Svg {...p}><path d="M4 9v6h3l9 4V5L7 9H4Z" /><path d="M19 9.5a3.5 3.5 0 0 1 0 5" /></Svg>
);
export const IconFile = (p: IconProps) => (
  <Svg {...p}><path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7l-4-4Z" />
    <path d="M14 3v4h4" /></Svg>
);
export const IconPicture = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10" r="1.6" /><path d="m4 17 5-4 3 2.5 4-4.5 4.5 5" /></Svg>
);
export const IconInbox = (p: IconProps) => (
  <Svg {...p}><path d="M3 13h4l1.5 3h7L17 13h4" />
    <path d="M5.5 5h13l2.5 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5l2.5-8Z" /></Svg>
);
export const IconSettings = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="3" />
    <path d="M12 2.5v2.2M12 19.3v2.2M4.2 4.2l1.6 1.6M18.2 18.2l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.2 19.8l1.6-1.6M18.2 5.8l1.6-1.6" /></Svg>
);

export const IconRepeat = (p: IconProps) => (
  <Svg {...p}><path d="M4 11V9a3 3 0 0 1 3-3h11" /><path d="m15 3 3 3-3 3" /><path d="M20 13v2a3 3 0 0 1-3 3H6" /><path d="m9 21-3-3 3-3" /></Svg>
);
export const IconChart = (p: IconProps) => (
  <Svg {...p}><path d="M4 20h16" /><path d="M7 20v-7M12 20V5M17 20v-10" /></Svg>
);
export const IconPlug = (p: IconProps) => (
  <Svg {...p}><path d="M9 3v5M15 3v5" /><path d="M6 8h12v3a6 6 0 0 1-12 0V8Z" /><path d="M12 17v4" /></Svg>
);

// ---- actions ---------------------------------------------------------------------------------
export const IconCopy = (p: IconProps) => (
  <Svg {...p}><rect x="9" y="9" width="11" height="11" rx="1.5" />
    <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" /></Svg>
);
export const IconCheck = (p: IconProps) => (
  // A symbol, not an arrow: never mirrored (§3.4).
  <Svg {...p}><path d="M4.5 12.5 9.5 17.5 19.5 6.5" /></Svg>
);
export const IconX = (p: IconProps) => (
  <Svg {...p}><path d="M6 6l12 12M18 6 6 18" /></Svg>
);
export const IconPrinter = (p: IconProps) => (
  <Svg {...p}><path d="M7 9V3.5h10V9" /><rect x="3.5" y="9" width="17" height="7" rx="1.5" />
    <path d="M7 14h10v6.5H7z" /></Svg>
);
export const IconSearch = (p: IconProps) => (
  // §14.3, a judgment call the visual designer made and I am implementing: the magnifier's
  // handle carries no meaning, so it does not mirror.
  <Svg {...p}><circle cx="10.5" cy="10.5" r="6" /><path d="M15 15l4.5 4.5" /></Svg>
);
export const IconKebab = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="5" r="1.2" fill="currentColor" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" />
    <circle cx="12" cy="19" r="1.2" fill="currentColor" /></Svg>
);
/** Direction-carrying: apply `.icon-mirror` at the call site. */
export const IconChevron = (p: IconProps) => (
  <Svg {...p}><path d="M9 5l7 7-7 7" /></Svg>
);
export const IconExternal = (p: IconProps) => (
  <Svg {...p}><path d="M14 4h6v6" /><path d="M20 4 11 13" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" /></Svg>
);
export const IconMail = (p: IconProps) => (
  <Svg {...p}><rect x="3" y="5.5" width="18" height="13" rx="1.5" /><path d="m3.8 6.8 8.2 6 8.2-6" /></Svg>
);
export const IconShield = (p: IconProps) => (
  <Svg {...p}><path d="M12 3 5 6v5.5c0 4.2 2.9 7.6 7 9.5 4.1-1.9 7-5.3 7-9.5V6l-7-3Z" /></Svg>
);
export const IconClock = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 7v5.2l3.2 2" /></Svg>
);
export const IconAlert = (p: IconProps) => (
  <Svg {...p}><path d="M12 4.5 21 19.5H3L12 4.5Z" /><path d="M12 10v4" />
    <circle cx="12" cy="16.8" r=".9" fill="currentColor" stroke="none" /></Svg>
);
export const IconInfo = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5.5" />
    <circle cx="12" cy="7.8" r=".9" fill="currentColor" stroke="none" /></Svg>
);
export const IconQuestion = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="8.5" />
    <path d="M9.6 9.4a2.4 2.4 0 0 1 4.7.6c0 1.6-2.3 1.9-2.3 3.4" />
    <circle cx="12" cy="16.6" r=".9" fill="currentColor" stroke="none" /></Svg>
);
export const IconBell = (p: IconProps) => (
  <Svg {...p}><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15l1.5-2Z" /><path d="M10 21h4" /></Svg>
);
export const IconLock = (p: IconProps) => (
  <Svg {...p}>
    <rect x="5" y="11" width="14" height="9" rx="2" />
    <path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </Svg>
);

export const IconTrash = (p: IconProps) => (
  <Svg {...p}><path d="M4 6.5h16" /><path d="M9.5 6.5V4.5h5v2" />
    <path d="M6.5 6.5 7.4 20a1 1 0 0 0 1 .9h7.2a1 1 0 0 0 1-.9l.9-13.5" /></Svg>
);
export const IconPlus = (p: IconProps) => (
  <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>
);
export const IconUpload = (p: IconProps) => (
  <Svg {...p}><path d="M12 15.5V4" /><path d="M7 9l5-5 5 5" /><path d="M4.5 15.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3" /></Svg>
);
/** A generic drive/folder mark — the drive-source badge's glyph (UX §4.1). A symbol, not an
 * arrow: never mirrored (§3.4). Deliberately plain (no brand triangle) — it must read as "a
 * storage location", never as Google's own Drive logo, which would be a lookalike-brand problem
 * the same family as the sign-in button's own rule. */
export const IconDrive = (p: IconProps) => (
  <Svg {...p}><path d="M4 4.5h11l5 8-5 8H4l5-8-5-8Z" /><path d="M9 4.5l5 8" /></Svg>
);

// ---------------------------------------------------------------------------------------------
// Drive connection tier — one new machine-state glyph (visual §4.1's chip glyph reused the
// existing 12px silhouette family; this one is a full 20px icon, distinct on purpose)
//
// `IconDriveDisconnected` (UX §3.3 note 2): "a distinct glyph, `⊘`, not `△` or `✖` — reusing
// BOUNCED's triangle or QUARANTINED's shield would visually claim this is the same KIND of event,
// which it is not (a graceful degradation, not a failure)." A circle-with-slash reads as "off /
// paused" in every icon language without borrowing either existing silhouette.
// ---------------------------------------------------------------------------------------------
export const IconDriveDisconnected = (p: IconProps) => (
  <Svg {...p}><circle cx="12" cy="12" r="8.5" /><path d="M6.5 17.5 17.5 6.5" /></Svg>
);

// ---------------------------------------------------------------------------------------------
// The five status glyphs (visual §2.4, §10)
//
// NOT Lucide, and not line icons: these are custom 12px silhouettes tuned to read at 12px and in
// GREYSCALE. Visual §2.4's conformance test is that a screenshot of Subscribers converted to
// 8-bit greyscale still separates all five rows — and if it does not, "the glyph is wrong, not
// the colour". They are disc / ring / minus-circle / triangle / shield, which stay distinct with
// no colour at all and under deutan, protan and tritan simulation.
//
// `currentColor` on both fill and stroke means the glyph inherits the CHIP'S TEXT colour, which
// is the AA-passing one — never the decorative border ratio.
// ---------------------------------------------------------------------------------------------

export type StatusGlyphKind = 'ACTIVE' | 'PENDING' | 'UNSUBSCRIBED' | 'BOUNCED' | 'QUARANTINED';

export function StatusGlyph({ kind, size = 12 }: { kind: StatusGlyphKind; size?: number }) {
  const common = {
    width: size, height: size, viewBox: '0 0 12 12',
    'aria-hidden': true as const, focusable: 'false' as const,
  };
  switch (kind) {
    // ● filled disc
    case 'ACTIVE':
      return <svg {...common}><circle cx="6" cy="6" r="4.2" fill="currentColor" /></svg>;
    // ○ hollow ring, 2px
    case 'PENDING':
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3.6" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      );
    // ⊖ minus-in-circle
    case 'UNSUBSCRIBED':
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <path d="M3.6 6h4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    // △ hollow triangle
    case 'BOUNCED':
      return (
        <svg {...common}>
          <path d="M6 1.4 11 10.4H1L6 1.4Z" fill="none" stroke="currentColor"
            strokeWidth="1.4" strokeLinejoin="round" />
        </svg>
      );
    // ⬟ shield
    case 'QUARANTINED':
      return (
        <svg {...common}>
          <path d="M6 1.2 10.4 3v3.4c0 2.6-1.8 4.7-4.4 5.4-2.6-.7-4.4-2.8-4.4-5.4V3L6 1.2Z"
            fill="currentColor" />
        </svg>
      );
  }
}

/** The heartbeat disc (visual §4.14). Filled when listening, a 2px ring when stale or unknown. */
export function HeartbeatDisc({ state }: { state: 'listening' | 'stale' | 'unknown' }) {
  return (
    <svg width={8} height={8} viewBox="0 0 8 8" aria-hidden focusable="false"
      className={`heartbeat-disc heartbeat-disc--${state}`}>
      {state === 'listening'
        ? <circle cx="4" cy="4" r="4" fill="currentColor" />
        : <circle cx="4" cy="4" r="3" fill="none" stroke="currentColor" strokeWidth="2" />}
    </svg>
  );
}

/** A completed narration step (visual §4.13). A real glyph, so it prints. */
export const StepCheck = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
    <path d="M3 8.4 6.4 11.8 13 5.2" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** A pending narration step: a 2px ring in the control colour. */
export const StepRing = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden focusable="false">
    <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="2" />
  </svg>
);

/** The blocking-lint glyph: an octagon, distinct from the warning triangle at 14px (§4.12). */
export const LintBlockGlyph = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden focusable="false">
    <path d="M4.6 1h4.8L13 4.6v4.8L9.4 13H4.6L1 9.4V4.6L4.6 1Z" fill="currentColor" />
  </svg>
);

export const LintWarnGlyph = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden focusable="false">
    <path d="M7 1.4 13 12.6H1L7 1.4Z" fill="currentColor" />
  </svg>
);

// ---- assistant (FT-2 Phase 5, visual 23 §1.4): geometric, no face, no figure ------------------
export const IconAssistant = (p: IconProps) => (
  <Svg {...p}><path d="M4 5h16v11H9.5L5 20v-4H4Z" /><path d="M8 9h8" /><path d="M8 12h5" /></Svg>
);
export const IconRows = (p: IconProps) => (
  <Svg {...p}><rect x="3.5" y="4.5" width="17" height="15" rx="1.5" /><path d="M3.5 9.5h17" /><path d="M3.5 14.5h17" /></Svg>
);
/** Direction-carrying: apply `.icon-mirror` at the call site (so it points inline-end-to-start = "forward" in RTL). */
export const IconArrow = (p: IconProps) => (
  <Svg {...p}><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></Svg>
);
