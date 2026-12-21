import { activeViews } from "@/extensions/registry";
import { ArrowUpRight, BookOpen, Boxes, FileText, FlaskConical, Gauge, Route } from "lucide-react";
import { useState } from "react";
import { useResearchCatalog } from "@/lib/useResearchCatalog";
import { enabledTemplates } from "@/lib/research";
import { ResearchTools } from "./ResearchTools";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useUiStore } from "@/lib/store";
import type { EntryDetailTarget } from "./EntryDetail";

/** Modules live inside these skills and are never catalog dependencies. */
export const RESEARCH_SKILLS = [
  { id: "research-planning", icon: Route },
  { id: "literature-research", icon: BookOpen },
  { id: "data-modeling", icon: Gauge },
  { id: "design-optimization", icon: Boxes },
  { id: "experiment-design", icon: FlaskConical },
  { id: "scientific-reporting", icon: FileText },
] as const;

export function ResearchSkills({ entries, onOpen, workspace }: {
  entries: EntryDetailTarget[];
  workspace: string | null;
  onOpen: (entry: EntryDetailTarget) => void;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const { catalog, error } = useResearchCatalog(workspace);
  const [category, setCategory] = useState("");
  const actions = activeViews(catalog).flatMap((view) => view.quickLinks).filter((item) => enabledTemplates(catalog, item.id));
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const prepare = (id: string, task: string) => {
    useUiStore.getState().setComposerDraft("/" + id + " " + task);
    navigate("/live");
  };

  return (
    <section aria-label={t("skills.research.core")} className="mt-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {RESEARCH_SKILLS.map(({ id, icon: Icon }) => {
          const entry = byName.get(id);
          return (
            <article key={id} className="flex min-w-0 flex-col gap-3 rounded-card border border-border bg-surface p-4">
              <div className="flex items-center justify-between gap-2">
                <Icon size={20} className="text-accent" aria-hidden />
                <span className={entry ? "text-xs text-muted" : "text-xs text-warn"}>
                  {entry ? t("skills.research.loaded") : t("skills.research.missing")}
                </span>
              </div>
              <h3 className="font-medium text-text">{t(`skills.research.${id}.title`)}</h3>
              <p className="flex-1 text-[13px] leading-relaxed text-muted">{t(`skills.research.${id}.description`)}</p>
              {catalog && <button type="button" onClick={() => {
                setCategory(id);
                document.getElementById("research-tools")?.scrollIntoView?.({ block: "nearest" });
              }} className="text-left text-sm text-accent hover:underline">{t("skills.research.open")}</button>}
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs">
                <button type="button" disabled={!entry} onClick={() => entry && onOpen(entry)}
                  className="text-muted hover:underline disabled:opacity-50">{t("skills.research.details")}</button>
                <button type="button" disabled={!entry}
                  onClick={() => prepare(id, t(`skills.research.${id}.draft`))}
                  className="inline-flex items-center gap-1 rounded-input bg-surface-2 px-2 py-1.5 font-medium text-text hover:text-accent disabled:opacity-50">
                  {t("skills.research.draft")} <ArrowUpRight size={14} />
                </button>
              </div>
            </article>
          );
        })}
      </div>
      {actions.length > 0 && <div className="mt-4 flex flex-wrap gap-4 text-sm text-accent">
        {actions.map(({ id, label }) => <button type="button" key={id}
          onClick={() => navigate("/workflows?template=" + encodeURIComponent(id))}>{t(label, { defaultValue: id })}</button>)}
      </div>}
      {error && <p role="alert" className="text-xs text-warn">{error}</p>}
      <p className="mt-4 text-xs leading-relaxed text-muted">{t("skills.research.hint")}</p>
      {catalog && workspace && <ResearchTools key={workspace} {...{catalog, workspace, category, setCategory}} />}
    </section>
  );
}
