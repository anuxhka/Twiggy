// Small outline icons for the phone bottom navigation (24px grid, stroke = currentColor).
import type { ReactNode } from "react";
import { Logo } from "./Icons";

const icon = (children: ReactNode) => (
  <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" style={{ strokeWidth: "var(--icon-stroke, 1.75)" }}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

export const TAB_ICONS = {
  // Genie's own lamp: the chat tab is Genie.
  chat: <Logo size={24} />,
  // Two people: group order.
  group: icon(<><circle cx="9" cy="8" r="3.2" /><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5" /><path d="M15.5 5.2a3.2 3.2 0 0 1 0 5.6M17.5 14.8c1.8.6 3 2.2 3.5 4.7" /></>),
  // Receipt: past orders.
  orders: icon(<><path d="M6 3h12v18l-2.5-1.6L13 21l-2.5-1.6L8 21l-2-1.3V3Z" /><path d="M9 8h6M9 12h6M9 16h3" /></>),
  // Single person: profile.
  profile: icon(<><circle cx="12" cy="8" r="3.8" /><path d="M4.5 20.5c.9-3.8 3.9-6 7.5-6s6.6 2.2 7.5 6" /></>),
  // Plug: connect via MCP.
  connect: icon(<><path d="M9 3v4M15 3v4" /><path d="M6.5 7h11v3.5a5.5 5.5 0 0 1-11 0V7Z" /><path d="M12 16v5" /></>),
} as const;
