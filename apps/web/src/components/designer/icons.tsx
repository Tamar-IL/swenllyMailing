/** Line icons for the designer, to the same geometry as `components/icons.tsx` (visual §10). */
import type { ReactNode } from 'react';
import type { BlockType } from '../../lib/api.ts';

const Svg = ({ children, size = 20, className }: { children: ReactNode; size?: number; className?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
    strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden focusable="false">{children}</svg>
);

const BLOCK_PATHS: Record<BlockType, ReactNode> = {
  hero: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M7 10h10M9 14h6" /></>,
  heading: <path d="M6 5v14M18 5v14M6 12h12" />,
  text: <path d="M4 7h16M4 12h16M4 17h10" />,
  list: <><path d="M4 7h11M4 12h11M4 17h11" /><path d="M19 7h.01M19 12h.01M19 17h.01" /></>,
  button: <><rect x="3" y="8" width="18" height="8" rx="3" /><path d="M9 12h6" /></>,
  callout: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M17 9v6M7 10h6M7 14h4" /></>,
  product: <><path d="M4 5h8l8 8-7 7-9-9V5Z" /><path d="M8.5 9.5h.01" /></>,
  coupon: <><path d="M3 8a2 2 0 0 0 0 4v0a2 2 0 0 1 0 4v2h18v-2a2 2 0 0 1 0-4 2 2 0 0 0 0-4V6H3v2Z" /><path d="M14 9v6" /></>,
  event: <><rect x="4" y="6" width="16" height="14" rx="2" /><path d="M4 11h16M9 4v4M15 4v4" /></>,
  columns: <><rect x="3" y="5" width="7" height="14" rx="1" /><rect x="14" y="5" width="7" height="14" rx="1" /></>,
  quote: <path d="M9 7c-3 1-4 3-4 6h4v4H4M19 7c-3 1-4 3-4 6h4v4h-5" />,
  divider: <path d="M3 12h18" />,
  spacer: <path d="M5 4h14M5 20h14M12 8v8M9.5 10.5 12 8l2.5 2.5M9.5 13.5 12 16l2.5-2.5" />,
  picture: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10" r="1.6" /><path d="m4 17 5-4 3 2.5 4-4.5 4.5 5" /></>,
  pictureText: <><rect x="12" y="6" width="9" height="12" rx="1.5" /><path d="m12.5 16 3-3 2 1.5 3-3" /><path d="M3 8h6M3 12h6M3 16h4" /></>,
  prices: <path d="M9 7h12M9 12h12M9 17h12M3 7h2M3 12h2M3 17h2" />,
  details: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M16 9h1M7 9h5M16 14h1M7 14h5" /></>,
  steps: <><circle cx="18" cy="6.5" r="2.5" /><circle cx="18" cy="17.5" r="2.5" /><path d="M18 9v6M4 6.5h8M4 17.5h8" /></>,
  stats: <path d="M4 20V12h4v8M10 20V5h4v15M16 20V9h4v11M3 20h18" />,
  file: <><path d="M6 3h8l5 5v13H6V3Z" /><path d="M14 3v5h5M9 13h7M9 17h7" /></>,
};
export const BlockIcon = ({ type, size }: { type: BlockType; size?: number }) => <Svg {...(size ? { size } : {})}>{BLOCK_PATHS[type]}</Svg>;

export const IconUp = () => <Svg size={18}><path d="M12 19V5M6 11l6-6 6 6" /></Svg>;
export const IconDown = () => <Svg size={18}><path d="M12 5v14M6 13l6 6 6-6" /></Svg>;
export const IconDuplicate = () => <Svg size={18}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4V4h11v1" /></Svg>;
export const IconRemove = () => <Svg size={18}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" /></Svg>;
export const IconGrip = () => <Svg size={18}><path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" /></Svg>;
export const IconPlus = () => <Svg size={18}><path d="M12 5v14M5 12h14" /></Svg>;
/** Undo and redo point the way reading goes. Drawn for Hebrew, where "back" is to the right; `.icon-back` mirrors them in LTR. */
export const IconUndo = () => <Svg size={18} className="icon-back"><path d="M15 5l5 5-5 5M20 10H9a5 5 0 0 0 0 10h3" /></Svg>;
export const IconRedo = () => <Svg size={18} className="icon-back"><path d="M9 5l-5 5 5 5M4 10h11a5 5 0 0 1 0 10h-3" /></Svg>;
export const IconChevron = () => <Svg size={16}><path d="m6 9 6 6 6-6" /></Svg>;
