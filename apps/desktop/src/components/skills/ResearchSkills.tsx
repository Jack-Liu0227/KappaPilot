import { ArrowUpRight, BookOpen, Boxes, FileText, FlaskConical, Gauge, Route } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useUiStore } from "@/lib/store";
import type { EntryDetailTarget } from "./EntryDetail";

/** Modules live inside these skills and are never catalog dependencies. */
export const RESEARCH_SKILLS = [
  { id: "thermal-conductivity-research", icon: Route, workflow: "inverse-design" },
  { id: "literature-review", icon: BookOpen, workflow: "literature-review" },
  { id: "materials-design", icon: Boxes, workflow: "crystal-design" },
  { id: "thermal-evaluation", icon: Gauge, workflow: "ai4kappa-screen" },
  { id: "synthesis-planning", icon: FlaskConical, workflow: "synthesis-plan" },
  { id: "research-report", icon: FileText, workflow: null },
] as const;

export function ResearchSkills({ entries, onOpen }: {
  entries: EntryDetailTarget[];
  onOpen: (entry: EntryDetailTarget) => void;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const prepare = (id: string, task: string) => {
    useUiStore.getState().setComposerDraft("/" + id + " " + task);
    navigate("/live");
  };

  return (
    <section aria-label={t("skills.research.core")} className="mt-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {RESEARCH_SKILLS.map(({ id, icon: Icon, workflow }) => {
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
              {workflow && (
                <button type="button" disabled={!entry} onClick={() => navigate(`/workflows?template=${workflow}`)}
                  className="rounded-input bg-accent px-3 py-2 text-[13px] font-medium text-white disabled:opacity-50">
                  {id === "thermal-conductivity-research" ? t("skills.research.study") : t("skills.research.workflow")}
                </button>
              )}
              {id === "thermal-conductivity-research" && (
                <button type="button" disabled={!entry} onClick={() => navigate("/workflows?template=experimental-feedback")}
                  className="text-left text-xs text-accent hover:underline disabled:opacity-50">
                  {t("skills.research.feedback")}
                </button>
              )}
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
      <p className="mt-4 text-xs leading-relaxed text-muted">{t("skills.research.hint")}</p>
    </section>
  );
}
