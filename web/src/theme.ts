// Light / dark / follow-the-system theme. The choice lives in localStorage; the
// `dark` class on <html> switches the palette (see index.css). A copy of the
// first-paint logic runs from public/theme-init.js so a dark page never flashes white.
import { useEffect, useState } from "react";

export type ThemePref = "system" | "light" | "dark";
export const THEME_PREFS: ThemePref[] = ["system", "light", "dark"];
export const THEME_KEY = "twiggy-theme";
// Browser UI (address bar / status bar) colour: brand orange in light, the header surface in dark.
const THEME_COLOR = { light: "#fafaf9", dark: "#150f0c" } as const;

const darkQuery = () => window.matchMedia("(prefers-color-scheme: dark)");

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    // Storage can be blocked (private mode, sandboxed frames); fall back to the system setting.
  }
  return "system";
}

export function applyTheme(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && darkQuery().matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  // In System mode each theme-color tag answers to its own media query; a forced choice overrides both.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    const own = m.media.includes("dark") ? THEME_COLOR.dark : THEME_COLOR.light;
    m.content = pref === "system" ? own : THEME_COLOR[pref];
  });
}

function saveThemePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, pref);
  } catch {
    // Not persisted, but still applied for this visit.
  }
}

/** Current theme preference and a setter that saves and applies it. */
export function useTheme(): [ThemePref, (pref: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(getThemePref);

  useEffect(() => {
    applyTheme(pref);
    if (pref !== "system") return;
    // Follow the OS switching between light and dark while the app is open.
    const q = darkQuery();
    const onChange = () => applyTheme("system");
    q.addEventListener("change", onChange);
    return () => q.removeEventListener("change", onChange);
  }, [pref]);

  useEffect(() => {
    // Keep other open tabs in step when the choice changes in one of them.
    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_KEY || e.key === null) setPref(getThemePref());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const update = (next: ThemePref) => {
    saveThemePref(next);
    setPref(next);
  };
  return [pref, update];
}
