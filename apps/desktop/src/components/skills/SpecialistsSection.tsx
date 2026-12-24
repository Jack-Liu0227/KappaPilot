import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import type { ResearchCatalog } from "@ai4s/sdk";
import { isTauri, listSpecialists } from "@/lib/tauri";
import { isGatewayWeb } from "@/lib/webMode";
import { MODEL_SETTINGS_CHANGED } from "@/lib/modelSettings";
import type { Specialist } from "@/lib/specialists";
import { useRuntimeStore } from "@/lib/runtime";
import { SpecialistAvatar } from "@/components/specialists/SpecialistAvatar";

export function SpecialistsSection({ catalog, query, overview }: { catalog: ResearchCatalog | null; query: string; overview: boolean }) {
  const { t } = useTranslation("pages");
  const agents = useRuntimeStore((state) => state.agents);
  const [managed, setManaged] = useState<Specialist[]>([]);
  const [error, setError] = useState("");
  const canEdit = isTauri && !isGatewayWeb;
  useEffect(() => {
    if (!canEdit) return;
    let current = true;
    const refresh = () => void listSpecialists().then((items) => { if (current) { setManaged(items); setError(""); } }, (reason) => { if (current) setError(String(reason)); });
    refresh();
    window.addEventListener(MODEL_SETTINGS_CHANGED, refresh);
    return () => { current = false; window.removeEventListener(MODEL_SETTINGS_CHANGED, refresh); };
  }, [canEdit]);
  const rows = new Map<string, { id: string; description: string; local?: Specialist }>();
  for (const item of managed) rows.set(item.id, { ...item, local: item });
  for (const agent of agents) if (agent.mode === "subagent" && !rows.has(agent.name)) rows.set(agent.name, { id: agent.name, description: agent.description });
  const matches = [...rows.values()].map((row) => ({ ...row, domains: catalog?.packages.filter((pkg) => pkg.specialists?.includes(row.id)) ?? [] })).filter(({ id, description, local, domains }) =>
    [id, description, ...(local?.skills ?? []), ...domains.map((pkg) => pkg.title)].some((value) => value.toLowerCase().includes(query)));
  const [expanded, setExpanded] = useState(false);
  if (overview && query && !matches.length) return null;
  return <section aria-label={t("skills.specialists.heading")} className="mt-6 rounded-card border border-border bg-surface p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[15px] font-medium text-text">{t("skills.specialists.heading")} <span className="text-xs text-muted">{matches.length}</span></h2>
      {canEdit && <Link className="rounded-input border border-border px-3 py-1.5 text-xs text-accent" to="/skills/specialists/new">{t("skills.specialists.new")}</Link>}
    </header>
    <p className="mt-1 text-xs text-muted">{t("skills.specialists.hint")}</p>
    {error && <p role="alert" className="mt-2 break-words text-xs text-warn">{error}</p>}
    {!matches.length && <p className="mt-3 text-sm text-muted">{t(query ? "skills.matrix.empty" : "skills.specialists.emptyTitle")}</p>}
    <div className="mt-3 grid gap-2 sm:grid-cols-2">{(overview && !expanded && !query ? matches.slice(0, 4) : matches).map(({ id, description, local, domains }) =>
      <Link className="flex min-w-0 gap-2.5 rounded-input border border-faint p-2.5 hover:border-accent/50" key={id} to={'/skills/specialists/' + encodeURIComponent(id)}>
        <SpecialistAvatar id={id} color={local?.color ?? null} icon={local?.icon ?? null} />
        <span className="min-w-0"><strong className="block break-all text-sm font-medium text-text">{id}</strong>
          <span className="line-clamp-2 text-xs text-muted">{description}</span>
          <span className="mt-1 block break-words text-[11px] text-accent">{[t(local ? "skills.specialists.sourceManaged" : "skills.specialists.sourceRuntime"), ...domains.map((pkg) => pkg.title), ...(local ? [local.skills?.join(", ") || t(local.skills ? "skills.specialists.skillsNone" : "skills.specialists.skillsAll")] : [])].join(" · ")}</span>
        </span>
      </Link>)}</div>
    {overview && !query && matches.length > 4 && <button className="mt-2 text-xs text-accent" onClick={() => setExpanded(!expanded)}>{expanded ? t("skills.showFewer") : t("skills.showAll", { count: matches.length })}</button>}
  </section>;
}
