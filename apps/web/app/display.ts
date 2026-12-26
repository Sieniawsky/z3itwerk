import { createContext, useContext } from "react";

/** How the app looks: a CRT phosphor palette, the screen mode, and whether the wait screen plays music. */
export type Display = { phosphor: Phosphor; mode: Mode; chiptune: boolean };
export type Phosphor = (typeof phosphors)[number][0];
export type Mode = (typeof modes)[number][0];

export const phosphors = [
  ["amiga", "Amiga", "cyan", "mauve"],
  ["green", "Green", "green", "sage"],
  ["amber", "Amber", "amber", "sand"],
  ["c64", "C64", "indigo", "slate"],
] as const;

export const modes = [
  ["auto", "Auto"],
  ["crt", "CRT"],
  ["print", "Printout"],
] as const;

export const defaultDisplay: Display = { phosphor: "amiga", mode: "auto", chiptune: false };

const cookieName = "z3display";

/** Reads the display cookie, falling back to the default for anything missing or unknown. */
export function readDisplay(cookieHeader: string | null): Display {
  const raw = cookieHeader?.match(new RegExp(`(?:^|;\\s*)${cookieName}=([^;]*)`))?.[1];
  let parsed: Partial<Record<keyof Display, unknown>> = {};
  try {
    parsed = raw ? JSON.parse(decodeURIComponent(raw)) : {};
  } catch {
    // A mangled cookie only costs the user their palette.
  }
  return {
    phosphor: phosphors.find(([id]) => id === parsed.phosphor)?.[0] ?? defaultDisplay.phosphor,
    mode: modes.find(([id]) => id === parsed.mode)?.[0] ?? defaultDisplay.mode,
    chiptune: parsed.chiptune === true,
  };
}

/** Written in the browser: the server reads it on the next page load, so the first paint has the right palette. */
export function writeDisplay(display: Display) {
  document.cookie = `${cookieName}=${encodeURIComponent(JSON.stringify(display))}; path=/; max-age=31536000; samesite=lax`;
}

export const DisplayContext = createContext<{ display: Display; setDisplay: (display: Display) => void }>({
  display: defaultDisplay,
  setDisplay: () => undefined,
});

export const useDisplay = () => useContext(DisplayContext);
