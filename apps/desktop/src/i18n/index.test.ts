import { describe, expect, it } from "vitest";
import i18n, { NAMESPACES } from "./index";
import { shippedLocales } from "./config";

describe("i18n instance", () => {
  it("initializes with English and the full namespace set", () => {
    expect(i18n.language).toBe("en");
    expect(NAMESPACES).toContain("common");
    expect(NAMESPACES.length).toBe(8);
  });

  it("resolves a seeded key", () => {
    expect(i18n.t("common:actions.save")).toBe("Save");
  });

  it.each(shippedLocales().map((locale) => locale.code))(
    "%s interpolates the product name without hiding caller variables",
    (lng) => {
      const subtitle = i18n.t("nav:projects.importSubtitle", { lng, name: "Test project" });
      expect(subtitle).toContain("KappaPilot");
      expect(subtitle).toContain("Test project");
      expect(subtitle).not.toContain("{{");
      expect(i18n.t("settings:computer.accessibilityHint", { lng })).toContain("KappaPilot Computer Use");
    },
  );

  it("falls back to English for a language this build does not ship", async () => {
    await i18n.changeLanguage("ja");
    // No bundle, not a registered locale → i18next answers from the fallback.
    expect(i18n.t("common:actions.save")).toBe("Save");
    await i18n.changeLanguage("en");
  });
});
