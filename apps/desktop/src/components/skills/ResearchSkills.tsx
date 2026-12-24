import { ArrowUpRight, ChevronRight } from "lucide-react";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { cn } from "@/lib/cn";
import { useUiStore } from "@/lib/store";
import type { EntryDetailTarget } from "./EntryDetail";
import type { CatalogSkill } from "./skillCatalog";

export { RESEARCH_SKILLS } from "./skillCatalog";

export function SkillCard({ skill, onOpen, onTools, onToggleEnabled }: {
  skill: CatalogSkill;
  onOpen: (entry: EntryDetailTarget) => void;
  onTools?: () => void;
  onToggleEnabled?: (skill: CatalogSkill, enabled: boolean) => void;
}) {
  const { t } = useTranslation("pages");
  const navigate = useNavigate();
  const titleId = useId();
  const { id, title, summary, available, icon: Icon } = skill;
  const source = skill.source && t(`skills.skillsListSection.source.${skill.source}`);
  const inspect = () => onOpen({
    id, kind: "skill", name: title, description: summary || skill.description,
    location: skill.location, label: source, content: skill.content,
    tier: skill.tier, packageId: skill.packageId, overridden: skill.overridden,
    enabled: skill.enabled,
  });
  const prepare = () => {
    useUiStore.getState().setComposerDraft("/" + id + " " + skill.draft);
    navigate("/live");
  };
  return (
    <article aria-label={title} className={cn("flex min-w-0 flex-col rounded-card border border-border bg-surface", !skill.enabled && "opacity-70")}>
      <button type="button" aria-labelledby={titleId} aria-haspopup="dialog" disabled={!available} onClick={inspect}
        className="flex w-full min-w-0 flex-1 flex-col gap-2 rounded-card p-3.5 text-left enabled:hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/50 disabled:cursor-default">
        <span className="flex w-full items-start gap-2">
          <Icon size={16} aria-hidden className="mt-0.5 shrink-0 text-accent" />
          <span className="min-w-0 flex-1">
            <span id={titleId} className="block break-words text-sm font-medium text-text">{title}</span>
            <code className="break-all text-[11px] text-muted">/{id}</code>
          </span>
          {available ? <>
            {!skill.enabled && (
              <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-warn">
                {t("skills.skillsListSection.disabled")}
              </span>
            )}
            {source && <span className="shrink-0 text-xs text-muted">{source}</span>}
            <ChevronRight size={14} aria-hidden className="mt-0.5 shrink-0 text-muted" />
          </> : <span className="shrink-0 text-xs text-warn">{t("skills.research.missing")}</span>}
        </span>
        {summary && <span className="line-clamp-3 break-words text-[13px] leading-relaxed text-muted">{summary}</span>}
      </button>
      <div className="mx-3.5 flex flex-wrap items-center gap-x-3 border-t border-faint py-1 text-xs">
        {onTools && <button type="button" onClick={onTools} className="min-h-8 text-accent hover:underline">{t("skills.research.open")}</button>}
        {onToggleEnabled && available && (
          <button
            type="button"
            role="switch"
            aria-checked={skill.enabled}
            aria-label={t("skills.skillsListSection.toggle", { name: title })}
            onClick={() => onToggleEnabled(skill, !skill.enabled)}
            className={cn(
              "inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] transition-colors",
              skill.enabled
                ? "border-accent/40 bg-accent/10 text-accent"
                : "border-border bg-surface-2 text-muted",
            )}
          >
            {skill.enabled ? t("skills.toolsGovernance.enabled") : t("skills.skillsListSection.disabled")}
          </button>
        )}
        <button type="button" disabled={!available || !skill.enabled} onClick={prepare} className="ml-auto inline-flex min-h-8 shrink-0 items-center gap-1 whitespace-nowrap text-text hover:text-accent disabled:opacity-50">
          {t("skills.research.draft")} <ArrowUpRight size={13} aria-hidden />
        </button>
      </div>
    </article>
  );
}
