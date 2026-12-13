export type Direction = "ltr" | "rtl";

export interface LocaleMeta {
  /** BCP-47 tag; also the i18next language key. */
  code: string;
  /** English name — for developer reference, never shown to users. */
  label: string;
  /** Endonym shown in the language switcher. */
  nativeName: string;
  dir: Direction;
  /** false = registered (direction/keys known) but not yet selectable. */
  shipped: boolean;
}

export const DEFAULT_LOCALE = "en";

/** localStorage key holding the user's chosen locale. */
export const LOCALE_KEY = "ai4s.locale";
export const SYSTEM_LOCALE = "system";

/** Registration order is the switcher's display order. The product ships
 *  English and Simplified Chinese only; a locale that is listed here but not
 *  shipped is a placeholder for a future translation and has no bundle, so it
 *  must never resolve. */
export const LOCALES: LocaleMeta[] = [
  { code: "en", label: "English", nativeName: "English", dir: "ltr", shipped: true },
  { code: "zh-Hans", label: "Simplified Chinese", nativeName: "简体中文", dir: "ltr", shipped: true },
];

export function shippedLocales(): LocaleMeta[] {
  return LOCALES.filter((l) => l.shipped);
}

export function localeMeta(code: string): LocaleMeta | undefined {
  return LOCALES.find((l) => l.code === code);
}

/** Map an arbitrary BCP-47 tag to the nearest SHIPPED locale:
 *  exact (case-insensitive) → same base language → DEFAULT_LOCALE.
 *  Unshipped locales are never a resolution target. */
export function resolveLocale(candidate: string | null | undefined): string {
  if (!candidate) return DEFAULT_LOCALE;
  const shipped = shippedLocales();
  const want = candidate.toLowerCase();
  const exact = shipped.find((l) => l.code.toLowerCase() === want);
  if (exact) return exact.code;
  const base = want.split("-")[0];
  const byBase = shipped.find((l) => l.code.toLowerCase().split("-")[0] === base);
  return byBase ? byBase.code : DEFAULT_LOCALE;
}

/** First-run guess when no preference is stored: saved value → OS/browser
 *  language → default. Persistence is owned by the store; this only seeds it. */
export function detectInitialLocale(): string {
  return resolveLocalePreference(readLocalePreference());
}

export function readLocalePreference(): string {
  return (typeof window !== "undefined" && window.localStorage.getItem(LOCALE_KEY)) || SYSTEM_LOCALE;
}

export function resolveLocalePreference(preference: string): string {
  return resolveLocale(preference === SYSTEM_LOCALE ? (typeof navigator !== "undefined" ? navigator.language : null) : preference);
}
