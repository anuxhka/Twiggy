// Outline icons used across the app (24px grid, stroke = currentColor), so the UI has
// one consistent look instead of emoji, which render differently on every device.
import type { ReactNode, SVGProps } from "react";

type IconProps = { size?: number; className?: string; title?: string } & Omit<SVGProps<SVGSVGElement>, "children">;

function make(paths: ReactNode, defaults: { fill?: boolean } = {}) {
  return function Icon({ size = 18, className = "", title, strokeWidth, style, ...rest }: IconProps) {
    return (
      <svg viewBox="0 0 24 24" width={size} height={size} fill={defaults.fill ? "currentColor" : "none"} stroke="currentColor"
        style={{ strokeWidth: strokeWidth ?? "var(--icon-stroke, 1.75)", ...style }} strokeLinecap="round" strokeLinejoin="round" className={`inline-block shrink-0 ${className}`}
        aria-hidden={title ? undefined : true} role={title ? "img" : undefined} {...rest}>
        {title && <title>{title}</title>}
        {paths}
      </svg>
    );
  };
}

export const CheckIcon = make(<path d="M5 12.5l4.5 4.5L19 7.5" />);
export const CheckCircleIcon = make(<><circle cx="12" cy="12" r="9" /><path d="M8 12.5l3 3 5-6" /></>);
export const ShieldIcon = make(<><path d="M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6L12 3Z" /><path d="M9 12l2 2 4-4" /></>);
export const XCircleIcon = make(<><circle cx="12" cy="12" r="9" /><path d="M9 9l6 6M15 9l-6 6" /></>);
export const AlertIcon = make(<><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5v.01" /></>);
export const SpinnerIcon = make(<path d="M12 3a9 9 0 1 0 9 9" />);
export const ArrowLeftIcon = make(<path d="M19 12H5M11 18l-6-6 6-6" />);
export const ArrowUpIcon = make(<path d="M12 19V5M6 11l6-6 6 6" />);
export const ChevronDownIcon = make(<path d="M6 9.5l6 6 6-6" />);
export const XIcon = make(<path d="M6 6l12 12M18 6L6 18" />);
export const CopyIcon = make(<><rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2.5" /><path d="M15.5 8.5V6A2.5 2.5 0 0 0 13 3.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5" /></>);
export const TrashIcon = make(<><path d="M4.5 6.5h15M9.5 6.5V5A1.5 1.5 0 0 1 11 3.5h2A1.5 1.5 0 0 1 14.5 5v1.5M6.5 6.5l.8 12a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9l.8-12" /><path d="M10 10.5v6M14 10.5v6" /></>);
export const MinusIcon = make(<path d="M5 12h14" />);
export const SearchIcon = make(<><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></>);
export const MapPinIcon = make(<><path d="M12 21s-7-6.1-7-11.3a7 7 0 0 1 14 0C19 14.9 12 21 12 21Z" /><circle cx="12" cy="9.7" r="2.5" /></>);
export const LocateIcon = make(<><circle cx="12" cy="12" r="6.5" /><circle cx="12" cy="12" r="1.5" /><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" /></>);
export const PlusIcon = make(<path d="M12 5v14M5 12h14" />);
export const MicIcon = make(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></>);
export const StopIcon = make(<rect x="6.5" y="6.5" width="11" height="11" rx="2" />, { fill: true });
export const VolumeIcon = make(<><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5Z" /><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a7.5 7.5 0 0 1 0 11" /></>);
export const VolumeOffIcon = make(<><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4v-5Z" /><path d="M16 9.5l5 5M21 9.5l-5 5" /></>);
export const FlameIcon = make(<path d="M12 21c-3.6 0-6-2.4-6-5.6 0-3.3 2.4-5.2 3.6-7.9.4 1.6 1.3 2.6 2.2 3.1.2-2.7 1.4-5.2 3.6-7.6.2 2.9 1.3 4.6 2.4 6.4.8 1.3 1.2 2.6 1.2 4 0 4.8-3.3 7.6-7 7.6Z" />);
export const CartIcon = make(<><path d="M3 4h2l2.2 10.2a1.5 1.5 0 0 0 1.5 1.2h8.6a1.5 1.5 0 0 0 1.5-1.1L20.5 8H6.2" /><circle cx="9.5" cy="19.5" r="1.3" /><circle cx="17" cy="19.5" r="1.3" /></>);
export const StarIcon = make(<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9L12 3.5Z" />, { fill: true });
export const ScooterIcon = make(<><circle cx="6" cy="17.5" r="2.5" /><circle cx="18" cy="17.5" r="2.5" /><path d="M8.5 17.5h7M15.5 17.5l-2-8.5h-3M13.5 9H17l1.5 6M4 14.5h5.5l1-3" /></>);
export const HomeIcon = make(<><path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1v-9Z" /></>);
export const SunIcon = make(<><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" /></>);
export const MoonIcon = make(<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z" />);
export const CloudIcon = make(<path d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5 4 4 0 0 1-.5 7.5H7Z" />);
export const CloudSunIcon = make(<><path d="M9.5 4.5v1.2M4.6 6.6l.9.9M3 11.5h1.2M14.4 6.6l-.9.9" /><path d="M6.7 11a3.4 3.4 0 0 1 6.1-2.3" /><path d="M9 19.5a3.5 3.5 0 0 1-.4-7 5 5 0 0 1 9.6 1.3 3 3 0 0 1-.4 5.7H9Z" /></>);
export const RainIcon = make(<><path d="M7 15a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5A4 4 0 0 1 17.5 15H7Z" /><path d="M8 18l-1 2.5M12 18l-1 2.5M16 18l-1 2.5" /></>);
export const SnowIcon = make(<><path d="M7 14a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5A4 4 0 0 1 17.5 14H7Z" /><path d="M8 18h.01M12 19h.01M16 18h.01M10 21h.01M14 21h.01" /></>);
export const StormIcon = make(<><path d="M7 14a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.6 1.5A4 4 0 0 1 17.5 14H7Z" /><path d="M12.5 14l-2 3.5h3l-2 3.5" /></>);
export const FogIcon = make(<path d="M4 9h16M6 13h12M4 17h16" />);

/** Spice level as small flame icons ("none" at 0), with the number for screen readers. */
export function SpiceLevel({ level }: { level: number }) {
  if (!level) return <span>no spice</span>;
  return (
    <span className="inline-flex items-center gap-px align-middle text-red-600" role="img" aria-label={`Spice ${level} of 5`}>
      {Array.from({ length: level }, (_, i) => <FlameIcon key={i} size={12} />)}
    </span>
  );
}

/**
 * Genie's logo: the lamp character, no background. In light mode a faint outline keeps
 * the cream lamp visible on white; in dark mode it stands out on its own.
 */
export function Logo({ size = 32, className = "" }: { size?: number; className?: string }) {
  return (
    <img src="/genie-lamp.png" alt="" aria-hidden width={size} height={size} draggable={false}
      className={`shrink-0 select-none [filter:drop-shadow(0_0_1px_rgba(68,64,60,0.55))] dark:[filter:none] ${className}`} />
  );
}

/** Swaps `off` for `on` in the same spot, with a short blur (index.css). */
export function IconSwap({ on, onIcon, offIcon }: { on: boolean; onIcon: ReactNode; offIcon: ReactNode }) {
  return (
    <span aria-hidden className="icon-swap">
      <span className={`grid ${on ? "" : "icon-out"}`}>{onIcon}</span>
      <span className={`grid ${on ? "icon-out" : ""}`}>{offIcon}</span>
    </span>
  );
}
