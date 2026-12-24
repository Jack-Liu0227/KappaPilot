import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SkillInfo } from "@ai4s/sdk";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "@/i18n";
import { useUiStore } from "@/lib/store";
import { SkillCard } from "./ResearchSkills";
import { catalogSkills } from "./skillCatalog";

const workspace = "/projects/builtin/lab";
const profile = "/app/runtime/agent/skills/";

function catalog(skills: SkillInfo[]) {
  return catalogSkills(skills, workspace, i18n.getFixedT(null, "pages"));
}

afterEach(async () => {
  useUiStore.getState().setComposerDraft(null);
  await i18n.changeLanguage("en");
});

it.each([
  ["en", "Word documents", "Browser automation", "AI4S research assistant"],
  ["zh-Hans", "Word 文档", "浏览器自动化", "AI4S 科研助手"],
])("uses the same actions and localized labels for bundled skills in %s", async (language, documentName, browserName, agentName) => {
  await i18n.changeLanguage(language);
  const user = userEvent.setup();
  const onOpen = vi.fn();
  const onTools = vi.fn();
  const skills = catalog(["docx", "kappapilot-browser", "ai4s-agent"].map((name) => ({
    name, description: "Upstream description", location: profile + name + "/SKILL.md", content: "# Loaded instructions",
  })));
  render(<MemoryRouter initialEntries={["/skills"]}><Routes>
    <Route path="/skills" element={skills.map((skill) => (
      <SkillCard key={skill.id} skill={skill} onOpen={onOpen} onTools={skill.id === "docx" ? onTools : undefined} />
    ))} />
    <Route path="/live" element={<p>Draft ready</p>} />
  </Routes></MemoryRouter>);
  const t = i18n.getFixedT(null, "pages");
  for (const name of [documentName, browserName, agentName]) {
    const card = within(screen.getByRole("article", { name }));
    expect(card.getByRole("button", { name })).toHaveAttribute("aria-haspopup", "dialog");
    expect(card.getByRole("button", { name: t("skills.research.draft") })).toBeEnabled();
  }
  expect(screen.queryByText("Upstream description")).not.toBeInTheDocument();
  const card = within(screen.getByRole("article", { name: documentName }));
  expect(card.getByText("/docx")).toBeVisible();
  expect(screen.getAllByRole("button", { name: t("skills.research.open") })).toHaveLength(1);
  await user.click(card.getByRole("button", { name: t("skills.research.open") }));
  expect(onTools).toHaveBeenCalledOnce();
  expect(onOpen).not.toHaveBeenCalled();
  await user.click(card.getByText(t("skills.research.docx.description")));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "docx", name: documentName,
    description: t("skills.research.docx.description"), content: "# Loaded instructions", location: profile + "docx/SKILL.md" }));
  const opener = card.getByRole("button", { name: documentName });
  expect(opener.querySelector("button")).toBeNull();
  opener.focus();
  await user.keyboard("{Enter}");
  expect(onOpen).toHaveBeenCalledTimes(2);
  await user.click(card.getByRole("button", { name: t("skills.research.draft") }));
  expect(onOpen).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Draft ready")).toBeVisible();
  expect(useUiStore.getState().composerDraft).toBe("/docx " + t("skills.research.docx.draft"));
});

it("keeps an authored name, description and stable command for project and user overrides", async () => {
  await i18n.changeLanguage("zh-Hans");
  const [entry] = catalog([{ id: "docx", name: "Lab notebook", description: "Review my lab notebooks.",
    location: workspace + "/.agents/skills/docx/SKILL.md" }]);
  expect(entry).toMatchObject({ source: "project", title: "Lab notebook", summary: "Review my lab notebooks.", draft: "" });
  const [userSkill] = catalog([{ name: "paper-writer", description: "My local writing guide", location: profile + "user/paper-writer/SKILL.md" }]);
  expect(userSkill).toMatchObject({ source: "user", title: "Paper writer", summary: "My local writing guide" });
  render(<MemoryRouter><SkillCard skill={entry} onOpen={vi.fn()} /></MemoryRouter>);
  await userEvent.setup().click(screen.getByRole("button", { name: i18n.t("pages:skills.research.draft") }));
  expect(useUiStore.getState().composerDraft).toBe("/docx ");
});

it("keeps the native browser, OpenCode help and issue reporting distinct from the bundled research skills", async () => {
  await i18n.changeLanguage("zh-Hans");
  const native = [{ id: "browser", name: "Browser" }, { id: "opencode", name: "OpenCode" }, { id: "report", name: "Report" }];
  const rows = catalog([
    ...native.map((skill) => ({ ...skill, description: "Native guide", location: "/builtin/" + skill.id + ".md" })),
    { name: "kappapilot-browser", description: "Browser connector", location: profile + "kappapilot-browser/SKILL.md" },
  ]);
  expect(Object.fromEntries(rows.map((entry) => [entry.id, entry.title]))).toEqual({
    browser: "应用内浏览器", opencode: "OpenCode 使用指南", report: "报告 OpenCode 问题", "kappapilot-browser": "浏览器自动化",
  });
});
