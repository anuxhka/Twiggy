// Light / dark switch, always in the top-right corner (the login screen and the header).
// It starts by following the system setting; one tap picks light or dark and remembers it.
import { useEffect, useState } from "react";
import { useTheme } from "../theme";
import { IconSwap, MoonIcon, SunIcon } from "./Icons";

const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

export function ThemeToggle({ className = "" }: { className?: string }) {
  const [pref, setPref] = useTheme();
  const [sysDark, setSysDark] = useState(systemDark);

  // While following the system, keep the switch in step with it.
  useEffect(() => {
    const q = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSysDark(q.matches);
    q.addEventListener("change", onChange);
    return () => q.removeEventListener("change", onChange);
  }, []);

  const dark = pref === "dark" || (pref === "system" && sysDark);
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      title={dark ? "Switch to light mode" : "Switch to dark mode"}
      onClick={() => setPref(dark ? "light" : "dark")}
      className={`relative inline-flex h-8 w-[3.75rem] shrink-0 items-center justify-between rounded-full border border-control bg-stone-100 px-1.5 text-stone-500 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${className}`}
    >
      <SunIcon size={15} className={dark ? "" : "invisible"} />
      <MoonIcon size={15} className={dark ? "invisible" : ""} />
      {/* The knob sits on the active side and shows that mode's icon. */}
      <span
        aria-hidden
        className={`absolute top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-full bg-raised text-brand-600 shadow-sm dark:bg-stone-200 dark:text-brand-700 dark:shadow-none transition-[left] duration-200 motion-reduce:transition-none ${dark ? "left-[calc(100%-1.75rem)]" : "left-1"}`}
      >
        <IconSwap on={dark} onIcon={<MoonIcon size={14} />} offIcon={<SunIcon size={14} />} />
      </span>
    </button>
  );
}
