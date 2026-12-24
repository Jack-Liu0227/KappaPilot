import { expect, it } from "vitest";
import { mountEditor } from "./codeMirrorSetup";

it.each([
  ["shell", 'echo "an argument with spaces"'],
  ["r", "print('a string with spaces')"],
] as const)("parses quoted strings in the %s editor", (language, doc) => {
  const parent = document.createElement("div");
  const editor = mountEditor({
    parent, doc, language, readOnly: true, lineNumbers: false,
    ariaLabel: undefined, placeholder: undefined, getCommands: () => [], onChange: () => {},
  });
  try {
    expect(parent.querySelector(".cm-content")?.textContent).toBe(doc);
  } finally {
    editor.destroy();
  }
});
