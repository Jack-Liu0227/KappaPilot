import { Link, useInRouterContext } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { useResearchCatalog } from "@/lib/useResearchCatalog";
import { activeViews, type PanelProps } from "@/extensions/registry";

export function WorkflowStarters({ workspace, onPick, showCards = true, inConversation = false }: PanelProps) {
  const { catalog, error } = useResearchCatalog(workspace);
  const inRouter = useInRouterContext();
  const { t } = useTranslation("pages");
  const toolboxLabel = t("skills.research.tools");
  return (
    <div className={cn("flex w-full min-w-0 flex-col items-center justify-center px-4 py-6", showCards && !inConversation && "min-h-[62vh]")}>
      <div className="w-full min-w-0 max-w-[540px]">
        {error && <p className="text-xs text-warn" role="alert">{error}</p>}
        {catalog && inRouter && <div className="mb-4 space-y-2 text-center">
          {showCards && !inConversation && <h2 className="text-lg font-semibold text-text">{t("skills.research.core")}</h2>}
          <Link className="text-sm font-medium text-accent hover:underline" to="/skills">{toolboxLabel}</Link>
          {showCards && <div className="flex flex-wrap justify-center gap-2">
            {catalog.workflows.map((flow) => <Link className="rounded-input border border-border px-2 py-1.5 text-xs text-text hover:text-accent"
              key={flow.id} to={"/workflows?template=flow-" + flow.id + (workspace ? "&workspace=" + encodeURIComponent(workspace) : "")}>{flow.title}</Link>)}
          </div>}
        </div>}
        {activeViews(catalog).map(({ id, Panel }) => (
          <Panel key={id} {...{ workspace, onPick, showCards, inConversation }} />
        ))}
      </div>
    </div>
  );
}
