import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOCALE,
  LOCALES,
  localeMeta,
  resolveLocale,
  shippedLocales,
} from "./config";

describe("locale registry", () => {
  it("ships exactly English and Simplified Chinese, in order", () => {
    expect(shippedLocales().map((l) => l.code)).toEqual(["en", "zh-Hans"]);
  });

  it("registers no locale without a bundle", () => {
    for (const l of LOCALES) expect(l.shipped).toBe(true);
  });

  it("marks every shipped locale left-to-right", () => {
    for (const l of LOCALES) expect(l.dir).toBe("ltr");
  });

  it("has a native name for every locale", () => {
    for (const l of LOCALES) expect(l.nativeName.length).toBeGreaterThan(0);
  });
});

describe("resolveLocale", () => {
  it("returns an exact shipped match (case-insensitive)", () => {
    expect(resolveLocale("zh-Hans")).toBe("zh-Hans");
    expect(resolveLocale("ZH-HANS")).toBe("zh-Hans");
    expect(resolveLocale("en")).toBe("en");
  });

  it("falls back to a base-language match", () => {
    expect(resolveLocale("en-GB")).toBe("en");
    expect(resolveLocale("zh-CN")).toBe("zh-Hans");
    expect(resolveLocale("zh-Hant")).toBe("zh-Hans");
  });

  it("never resolves to a language this build does not ship", () => {
    expect(resolveLocale("ja")).toBe(DEFAULT_LOCALE);
    expect(resolveLocale("fr-CA")).toBe(DEFAULT_LOCALE);
  });

  it("falls back to the default for unknown or empty input", () => {
    expect(resolveLocale("xx")).toBe(DEFAULT_LOCALE);
    expect(resolveLocale(null)).toBe(DEFAULT_LOCALE);
    expect(resolveLocale(undefined)).toBe(DEFAULT_LOCALE);
  });
});

describe("locale metadata", () => {
  it("looks up a shipped locale and reports nothing for a dropped one", () => {
    expect(localeMeta("zh-Hans")?.nativeName).toBe("简体中文");
    expect(localeMeta("ja")).toBeUndefined();
  });
});
