import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Command } from "cmdk";
import { useNavigate } from "react-router-dom";
import {
  Moon,
  NotebookPen,
  PackagePlus,
  Plus,
  Settings,
} from "lucide-react";
import { useUiStore } from "@/lib/store";
import { draftKeyFor, openDraftScreen, useRuntimeStore } from "@/lib/runtime";
import { DEFAULT_PROJECT, findLeaf, useLayoutStore } from "@/lib/layout";
import { useIsMobile } from "@/lib/useIsMobile";
import { useResearchCatalog } from "@/lib/useResearchCatalog";
import { activeViews, type PaletteStarter } from "@/extensions/registry";
import { enabledTemplates } from "@/lib/research";

interface Action {
  id: string;
  label: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette() {
  const { t } = useTranslation("nav");
  const { t: sessionText } = useTranslation("session");
  const open = useUiStore((s) => s.paletteOpen);
  const setOpen = useUiStore((s) => s.setPaletteOpen);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const navigate = useNavigate();
  // A phone shows one pane, so there is no Screen to open.
  const newPaneAllowed = !useIsMobile();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen(!useUiStore.getState().paletteOpen);
      }
      // Consume Esc only when the palette is open — a marked-handled Esc must
      // not also interrupt a running agent turn (LiveSessionPage listens too).
      if (e.key === "Escape" && useUiStore.getState().paletteOpen) {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const close = () => setOpen(false);

  const current = useRuntimeStore.getState();
  const focus = useLayoutStore.getState();
  const focused = newPaneAllowed && focus.tree && focus.focusedLeafId ? findLeaf(focus.tree, focus.focusedLeafId) : null;
  const session = focused ? focused.sessionId : current.currentId;
  const workspace = current.sessions?.find((item) => item.id === session)?.directory ?? current.workspace;
  const { catalog } = useResearchCatalog(open ? workspace : null);
  const starters = activeViews(catalog).flatMap((v) => v.palette).filter((item) => enabledTemplates(catalog, item.id));
  const runWorkflow = async (starter: PaletteStarter) => {
    close();
    const layout = useLayoutStore.getState();
    const leaf = newPaneAllowed && layout.tree && layout.focusedLeafId ? findLeaf(layout.tree, layout.focusedLeafId) : null;
    const runtime = useRuntimeStore.getState();
    const sessionId = leaf ? leaf.sessionId ?? undefined : runtime.currentId ?? undefined;
    const draftKey = leaf && !sessionId ? draftKeyFor(leaf.id) : undefined;
    const prompt = await starter.prepare();
    if (!prompt) {
      navigate("/settings/connectors");
      return;
    }
    const id = starter.workflow ? await runtime.sendPrompt(prompt, sessionId, draftKey, undefined, undefined, starter.workflow())
      : await runtime.sendPrompt(prompt, sessionId, draftKey, undefined, undefined);
    if (id && leaf && !sessionId) layout.bindSession(leaf.id, id);
    if (id) navigate(`/live/${id}`);
  };

  const actions: Action[] = [
    { id: "new", label: t("commandPalette.actions.newSession"), icon: <Plus size={16} />, run: () => { if (newPaneAllowed) openDraftScreen(DEFAULT_PROJECT); useRuntimeStore.getState().startDraft(); navigate("/live"); close(); } },
    ...(catalog?.workflows ?? []).map((flow) => ({
      id: "flow-" + flow.id, label: flow.title, icon: <NotebookPen size={16} />,
      run: () => { navigate("/workflows?template=flow-" + flow.id + (workspace ? "&workspace=" + encodeURIComponent(workspace) : "")); close(); },
    })),
    ...starters.map((starter) => ({ id: starter.id, label: sessionText(starter.titleKey, { defaultValue: starter.id }), icon: starter.icon, run: () => void runWorkflow(starter) })),
    { id: "notebooks", label: t("commandPalette.actions.openNotebooks"), icon: <NotebookPen size={16} />, run: () => { navigate("/notebooks"); close(); } },
    { id: "skills", label: t("commandPalette.actions.manageSkills"), icon: <PackagePlus size={16} />, run: () => { navigate("/skills"); close(); } },
    { id: "settings", label: t("commandPalette.actions.openSettings"), icon: <Settings size={16} />, run: () => { navigate("/settings"); close(); } },
    { id: "theme", label: t("commandPalette.actions.toggleTheme"), icon: <Moon size={16} />, run: () => { toggleTheme(); close(); } },
  ];

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 px-3 pt-[16vh]"
      onClick={close}
    >
      <div onClick={(e) => e.stopPropagation()} className="w-full min-w-0 max-w-lg">
        <Command
          label={t("commandPalette.ariaLabel")}
          className="overflow-hidden rounded-card border border-border bg-surface shadow-pop"
        >
          <Command.Input
            autoFocus
            placeholder={t("commandPalette.placeholder")}
            className="w-full border-b border-border bg-transparent px-4 py-3 text-sm text-text outline-none placeholder:text-muted"
          />
          <Command.List className="max-h-80 overflow-y-auto p-2">
            <Command.Empty className="px-3 py-6 text-center text-sm text-muted">
              {t("commandPalette.noResults")}
            </Command.Empty>
            {actions.map((a) => (
              <Command.Item
                key={a.id}
                value={a.label}
                onSelect={a.run}
                className="flex cursor-pointer items-center gap-3 rounded-input px-3 py-2 text-sm text-text data-[selected=true]:bg-surface-2"
              >
                <span className="text-muted">{a.icon}</span>
                {a.label}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
