import type { ResearchModelAsset, ResearchPackage } from "@ai4s/sdk";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";

export function formatModelBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function DomainModelAssets({
  pkg,
  compact = false,
}: {
  pkg?: ResearchPackage;
  compact?: boolean;
}) {
  const { t } = useTranslation("pages");
  const assets: ResearchModelAsset[] = pkg?.modelAssets ?? [];
  if (assets.length === 0) return null;

  const readyCount = assets.filter((asset) => asset.ready).length;
  const totalBytes = assets.reduce((sum, asset) => sum + (asset.totalBytes || 0), 0);

  if (compact) {
    return (
      <div className="mt-2 space-y-1.5 rounded-input border border-border/60 bg-bg/60 p-2 text-[11px]">
        <div className="flex flex-wrap items-center justify-between gap-1 font-medium text-text">
          <span>{t("skills.architecture.modelsHeading")}</span>
          <span className={cn("tabular-nums", readyCount === assets.length ? "text-accent" : "text-warn")}>
            {t("skills.architecture.modelsReady", {
              ready: readyCount,
              total: assets.length,
              size: formatModelBytes(totalBytes),
            })}
          </span>
        </div>
        <div className="flex flex-wrap gap-1">
          {assets.map((asset) => (
            <span
              key={asset.id}
              title={asset.description ?? asset.title}
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px]",
                asset.ready
                  ? "border-accent/30 bg-accent/10 text-text"
                  : "border-warn/40 bg-warn/10 text-warn",
              )}
            >
              <span className="font-medium">{asset.title}</span>
              <span className="text-muted tabular-nums">{formatModelBytes(asset.totalBytes)}</span>
            </span>
          ))}
        </div>
      </div>
    );
  }

  return (
    <section
      aria-label={t("skills.architecture.modelsHeading")}
      className="space-y-2 rounded-input border border-border/80 bg-surface-2/50 p-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-text">{t("skills.architecture.modelsHeading")}</span>
        <span className={cn("tabular-nums font-medium", readyCount === assets.length ? "text-accent" : "text-warn")}>
          {t("skills.architecture.modelsReady", {
            ready: readyCount,
            total: assets.length,
            size: formatModelBytes(totalBytes),
          })}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {assets.map((asset) => {
          const bindings = [...(asset.skills ?? []), ...(asset.tools ?? [])];
          return (
            <div
              key={asset.id}
              className="space-y-1 rounded-input border border-border bg-surface p-2.5 text-[11px]"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium text-text">{asset.title}</span>
                <span
                  className={cn(
                    "shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                    asset.ready
                      ? "border-accent/30 bg-accent/10 text-accent"
                      : "border-warn/40 bg-warn/10 text-warn",
                  )}
                >
                  {t(asset.ready ? "skills.architecture.modelReadyBadge" : "skills.architecture.modelMissingBadge")}
                </span>
              </div>
              {asset.description && <p className="text-muted leading-snug">{asset.description}</p>}
              <div className="flex flex-wrap items-center justify-between gap-1 text-muted">
                <span className="tabular-nums">
                  {formatModelBytes(asset.totalBytes)} · {asset.files.length}
                </span>
                {bindings.length > 0 && <code className="truncate text-[10px]">{bindings.join(", ")}</code>}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
