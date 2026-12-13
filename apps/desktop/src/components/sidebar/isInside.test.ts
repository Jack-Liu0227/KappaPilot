import { describe, expect, it } from "vitest";
import { isInside } from "./Sidebar";

describe("isInside", () => {
  it("recognizes a folder inside the workspace, at any depth", () => {
    expect(isInside("/Users/a/Documents/KappaPilot/仙侠克苏鲁", "/Users/a/Documents/KappaPilot")).toBe(true);
    expect(isInside("/Users/a/Documents/KappaPilot/projects/bci", "/Users/a/Documents/KappaPilot")).toBe(true);
    expect(isInside("/Users/a/Documents/KappaPilot", "/Users/a/Documents/KappaPilot")).toBe(true);
  });

  it("compares whole segments — a shared prefix is not containment", () => {
    // The bug a naive startsWith would have: this folder is NOT in the workspace.
    expect(isInside("/Users/a/Documents/KappaPilot-old/x", "/Users/a/Documents/KappaPilot")).toBe(false);
    expect(isInside("/Users/a/Documents/Other", "/Users/a/Documents/KappaPilot")).toBe(false);
  });

  it("ignores trailing slashes and doubled separators", () => {
    expect(isInside("/base/proj/", "/base/")).toBe(true);
    expect(isInside("/base//proj", "/base")).toBe(true);
  });

  it("handles Windows separators", () => {
    expect(isInside("C:\\Users\\a\\KappaPilot\\proj", "C:\\Users\\a\\KappaPilot")).toBe(true);
    expect(isInside("C:\\Users\\a\\Elsewhere", "C:\\Users\\a\\KappaPilot")).toBe(false);
  });

  it("treats an empty base as containing nothing", () => {
    expect(isInside("/base/proj", "")).toBe(false);
  });
});
