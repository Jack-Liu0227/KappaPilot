// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import presets from "../../../../examples/starter-inputs.json";
import { withStarterInputs } from "./starterInputs";

const examples = new URL("../../../../examples/", import.meta.url);
const root = new URL("../", examples);
const bundle = JSON.parse(readFileSync(new URL("apps/desktop/src-tauri/tauri.conf.json", root), "utf8")).bundle.resources;

it.each(Object.entries(presets))("stages existing inputs from the declared desktop pack for %s", (key, preset) => {
  const [packageId, templateId] = key.split("/");
  expect(withStarterInputs({ packageId, templateId, inputs: {} })).toMatchObject(preset);
  expect(bundle["../../../examples/" + preset.example]).toBe("examples/" + preset.example + "/");
  for (const value of Object.values(preset.inputs)) {
    if (typeof value === "string" && value.includes("/")) {
      expect(value.startsWith(preset.example + "/")).toBe(true);
      expect(existsSync(fileURLToPath(new URL(value, examples))), value).toBe(true);
    }
  }
});

it("preserves explicit input overrides and does not stage a pack for an unknown domain", () => {
  const intent = { packageId: "materials-atomistic", templateId: "structure-relax-phonon", inputs: { structurePath: "own/unit.cif" } };
  expect(withStarterInputs(intent).inputs).toEqual(intent.inputs);
  expect(withStarterInputs({ ...intent, packageId: "custom" }).example).toBeUndefined();
});
