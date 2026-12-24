// The body of an order preview card (lines, total, ETA and the server's safety
// checks). Shared by Genie's chat preview and the one-tap reorder card, so both
// look the same; each caller adds its own Yes/No buttons.
import type { ReactNode } from "react";
import type { Preview, SafetyCheck } from "../api";
import { AlertIcon, CheckIcon } from "./Icons";

/** Something to know before saying yes, in line with the text around it. */
function Note({ children }: { children: ReactNode }) {
  return (
    <p className="mt-2 flex items-start gap-2 font-medium text-amber-900">
      <AlertIcon size={16} className="mt-0.5 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/** "Why it's safe": the checks the server ran on this exact cart, in even columns. */
export function SafetyChecks({ checks }: { checks: SafetyCheck[] }) {
  if (!checks.length) return null;
  return (
    <div className="@container mt-4 border-t border-dashed border-control pt-4">
      <ul className="grid gap-x-6 gap-y-2 @sm:grid-cols-2" aria-label="Safety checks">
        {checks.map((c) => (
          <li key={c.label} className="flex items-start gap-2">
            <CheckIcon size={16} className="mt-0.5 shrink-0 text-green-800" />
            <span className="min-w-0 break-words">{c.label}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PreviewSummary({ p }: { p: Preview }) {
  const checks = p.safety_checks ?? [];
  const warnings = checks.filter((c) => !c.ok);
  return (
    <>
      <div className="text-base font-semibold">Order preview: {p.restaurant.name}</div>
      <ul className="mt-3 space-y-1.5">
        {p.items.map((i) => (
          <li key={i.dish_id} className="flex justify-between gap-4"><span className="min-w-0 break-words">{i.quantity} × {i.name}</span><span className="shrink-0">₹{i.line_total}</span></li>
        ))}
      </ul>
      <div className="mt-3 flex justify-between border-t border-dashed border-control pt-3 text-base font-semibold"><span>Total</span><span>₹{p.total}</span></div>
      <div className="mt-1 text-stone-600">Reaches {p.deliver_to} in ~{p.eta_minutes} min</div>
      {/* Anything that isn't a plain pass sits by the total it is about, not among the ticks. */}
      {warnings.map((c) => <Note key={c.label}>{c.label}</Note>)}
      {p.high_value && <Note>Above ₹2,000, so you'll be asked to confirm twice</Note>}
      {!p.high_value && p.over_budget && !checks.length && <Note>Above your ₹{p.budget} budget</Note>}
      <SafetyChecks checks={checks.filter((c) => c.ok)} />
    </>
  );
}
