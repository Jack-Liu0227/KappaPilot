import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderAt } from "@/test/render";
import { useUiStore } from "@/lib/store";
import { useRuntimeStore } from "@/lib/runtime";
import i18n from "@/i18n";

// COPYCAT RULE: useUiStore is module-global; reset the locale after each test
// so this suite never bleeds a non-English locale into other test files.
afterEach(async () => {
  useUiStore.getState().setLocale("en");
  await i18n.changeLanguage("en");
});

// COPYCAT RULE: useRuntimeStore is also module-global — restore the
// disconnected default after any test that fakes a "ready" runtime.
const RUNTIME_DEFAULTS = {
  status: useRuntimeStore.getState().status,
  skills: useRuntimeStore.getState().skills,
  workspace: useRuntimeStore.getState().workspace,
  agents: useRuntimeStore.getState().agents,
  tools: useRuntimeStore.getState().tools,
  detectTools: useRuntimeStore.getState().detectTools,
  loadCatalog: useRuntimeStore.getState().loadCatalog,
};
afterEach(() => useRuntimeStore.setState(RUNTIME_DEFAULTS));

describe("NotebooksPage strings (i18n)", () => {
  it("renders the page heading and the desktop-only empty state in English", async () => {
    renderAt("/notebooks");
    expect(await screen.findByRole("heading", { level: 1, name: "Notebooks" })).toBeInTheDocument();
    expect(screen.getByText("Notebooks are available in the desktop app.")).toBeInTheDocument();
    expect(screen.getByText("New notebook")).toBeInTheDocument();
  });
});

describe("FilesPage strings (i18n)", () => {
  it("renders the desktop-only explorer message and the preview prompt in English", async () => {
    renderAt("/files");
    expect(await screen.findByText("The file explorer is available in the desktop app.")).toBeInTheDocument();
    expect(screen.getByText("Select a file to preview it here.")).toBeInTheDocument();
  });
});

describe("SkillsPage strings (i18n)", () => {
  it("renders the heading, subtitle, and disconnected-runtime prompt in English", async () => {
    renderAt("/skills");
    expect(await screen.findByRole("heading", { level: 1, name: "Skills & tools" })).toBeInTheDocument();
    expect(screen.getByText("Browse and manage the skills and tools available to your workspace.")).toBeInTheDocument();
    expect(screen.getByText("Connect the runtime to list its loaded skills.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install skill" })).toBeDisabled();
  });

  it("translates the heading, subtitle, and disconnected prompt in Chinese", async () => {
    await i18n.changeLanguage("zh-Hans");
    renderAt("/skills");
    expect(await screen.findByRole("heading", { level: 1, name: "技能与工具" })).toBeInTheDocument();
    expect(screen.getByText("浏览并管理当前工作区可用的技能与科研工具。")).toBeInTheDocument();
    expect(screen.getByText("连接运行时以列出其已加载的技能。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "安装技能" })).toBeDisabled();
  });

  it("renders loaded skills with their localized research descriptions", async () => {
    useRuntimeStore.setState({
      status: "ready",
      skills: [{ name: "data-modeling", description: "Fits tabular models", location: "<built-in>" }],
      loadCatalog: async () => {},
      detectTools: async () => {},
    });
    renderAt("/skills");
    expect(await screen.findByRole("heading", { level: 2, name: /^Skills\b/ })).toBeInTheDocument();
    expect(screen.getByText("Data and modeling")).toBeInTheDocument();
    expect(screen.getByText("Profile data, analyze correlations, fit a baseline and make predictions.")).toBeInTheDocument();

    await i18n.changeLanguage("zh-Hans");
    expect(await screen.findByRole("heading", { level: 2, name: /^技能/ })).toBeInTheDocument();
    expect(screen.getByText("数据与建模")).toBeInTheDocument();
    expect(screen.getByText("检查数据质量，分析相关性，训练、验证和应用模型。")).toBeInTheDocument();
  });

  it("labels bundled, installed, and project skills from the migrated profile paths", async () => {
    useRuntimeStore.setState({
      status: "ready",
      workspace: "C:\\work\\project",
      skills: [
        {
          name: "bundled",
          description: "Bundled skill",
          location: "/app/runtime/agent/skills/bundled/SKILL.md",
        },
        {
          name: "installed",
          description: "Installed skill",
          location: "/app/runtime/agent/skills/user/installed/SKILL.md",
        },
        {
          name: "project-skill",
          description: "Project skill",
          location: "C:\\work\\project\\.agents\\skills\\project\\SKILL.md",
        },
        {
          name: "global-skill",
          description: "Global skill",
          location: "C:\\Users\\user\\.agents\\skills\\global\\SKILL.md",
        },
      ],
      loadCatalog: async () => {},
      detectTools: async () => {},
    });
    renderAt("/skills");

    expect(await screen.findByText("Bundled skill")).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Bundled" })).toHaveTextContent("built-in");
    expect(screen.getByRole("article", { name: "Installed" })).toHaveTextContent("user");
    expect(screen.getByRole("article", { name: "Project skill" })).toHaveTextContent("project");
    expect(screen.getByRole("article", { name: "Global skill" })).toHaveTextContent("user");
  });
});
