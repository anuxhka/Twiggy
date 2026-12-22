// Shared control styles, so every button, field and dropdown in the app is the same size and shape.
import type { SelectHTMLAttributes } from "react";
import { ChevronDownIcon } from "./Icons";

export const label = "block text-sm font-medium text-stone-700";
export const field = "w-full rounded-lg border border-control bg-white px-3 text-[15px] font-normal focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100";
export const input = `mt-1.5 block h-11 ${field}`;
export const primary = "press rounded-lg bg-brand-600 font-medium text-white hover:bg-brand-700 disabled:opacity-50";
/** Every icon-only button: a 40px target around a 20px icon. */
export const iconButton = "press grid size-10 shrink-0 place-items-center rounded-full text-stone-600 hover:bg-stone-100 disabled:opacity-50";

/** A native <select> (so phones show their own picker) with our chevron instead of the browser's. */
export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative block ${className}`}>
      <select {...rest} className={`h-11 cursor-pointer appearance-none pr-10 ${field}`}>{children}</select>
      <ChevronDownIcon size={20} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-stone-500" />
    </span>
  );
}
