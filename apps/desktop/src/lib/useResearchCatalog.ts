import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ResearchCatalog } from "@ai4s/sdk";
import { getWorkflowClient } from "./workflow";

/** Always read from the selected host project, including Gateway sessions. */
export function useResearchCatalog(workspace?: string | null, retainOnRefresh = false) {
  const [snapshot, setSnapshot] = useState<{ workspace?: string | null; revision: number; value: ResearchCatalog } | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    const refresh = () => setRevision((n) => n + 1);

    setError("");
    const client = workspace === null ? null : getWorkflowClient(workspace);
    if (client?.researchCatalog) {
      void client.researchCatalog().then((value) => { if (current) setSnapshot({ workspace, revision, value }); })
        .catch((reason: unknown) => { if (current) setError(String(reason)); });
    }
    window.addEventListener("research-updated", refresh);
    return () => { current = false; window.removeEventListener("research-updated", refresh); };
  }, [workspace, revision]);
  // A render for project B must never reuse project A's extension permissions.
  const catalog = snapshot && snapshot.workspace === workspace && (retainOnRefresh || snapshot.revision === revision) ? snapshot.value : null;
  const { t } = useTranslation("pages");
  const localized = useMemo(() => {
    if (!catalog) return null;
    const title = (entry: { id: string; title: string }) =>
      t("skills.research.labels." + entry.id.replaceAll(".", "_"), { defaultValue: entry.title });
    return {
      ...catalog,
      packages: catalog.packages.map((pkg) => ({ ...pkg, title: title(pkg) })),
      workflows: catalog.workflows.map((flow) => ({ ...flow, title: title(flow) })),
      tools: catalog.tools.map((tool) => ({
        ...tool, title: title(tool),
        fields: tool.fields.map((field) => ({
          ...field,
          label: t("skills.research.fields." + tool.id.replaceAll(".", "_") + "_" + field.key, { defaultValue: field.label }),
        })),
      })),
    };
  }, [catalog, t]);
  return { catalog: localized, sourceCatalog: catalog, error };
}
