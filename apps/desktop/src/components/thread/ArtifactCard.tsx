import { memo } from "react";
import {
  Box,
  FileBarChart,
  FileCode2,
  FileText,
  Image as ImageIcon,
  NotebookPen,
  PanelRightOpen,
  Paperclip,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ArtifactBlock, ArtifactKind } from "@ai4s/shared";
import { cn } from "@/lib/cn";

const ICON: Record<ArtifactKind, React.ReactNode> = {
  figure: <ImageIcon size={15} />,
  script: <FileCode2 size={15} />,
  report: <FileText size={15} />,
  table: <FileBarChart size={15} />,
  notebook: <NotebookPen size={15} />,
  model: <Box size={15} />,
  data: <Paperclip size={15} />,
};

/** A file the agent produced or linked, surfaced cleanly as a clickable row that opens in the right sidebar. */
export const ArtifactCard = memo(function ArtifactCard({
  block,
  onOpen,
}: {
  block: ArtifactBlock;
  onOpen?: (a: ArtifactBlock) => void;
}) {
  const { t } = useTranslation(["session", "common"]);
  const title = block.presentation?.title?.trim() || block.filename;
  const subtitle = block.path && block.path !== title ? block.path : undefined;
  return (
    <div
      className={cn(
        "group flex items-center gap-2.5 rounded-input border border-border bg-surface px-3 py-2 text-sm transition-colors",
        onOpen && "cursor-pointer hover:border-accent/45 hover:bg-surface-2/80",
      )}
      onClick={onOpen ? () => onOpen(block) : undefined}
      onKeyDown={
        onOpen
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onOpen(block);
              }
            }
          : undefined
      }
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
    >
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-surface-2 text-accent ring-1 ring-border/70">
        {ICON[block.artifact]}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            "block truncate font-medium text-text",
            onOpen && "text-link underline-offset-2 group-hover:underline",
          )}
        >
          {title}
        </span>
        {subtitle && (
          <span
            className="block truncate font-mono text-[11px] text-muted"
            title={block.path}
          >
            {subtitle}
          </span>
        )}
      </span>
      <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] text-muted ring-1 ring-border">
        {t(`artifact.kind.${block.artifact}`)}
      </span>
      {block.tool && block.tool !== "present_artifact" && (
        <span className="hidden shrink-0 truncate text-xs text-muted sm:inline">
          {t("artifact.via", { tool: block.tool })}
        </span>
      )}
      {onOpen && (
        <span className="flex shrink-0 items-center gap-1 rounded-input px-2 py-1 text-xs font-medium text-link">
          <PanelRightOpen size={13} />
          <span>{t("artifact.openInPanel")}</span>
        </span>
      )}
    </div>
  );
});
