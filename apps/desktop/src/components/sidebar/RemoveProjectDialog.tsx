import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useRuntimeStore } from "@/lib/runtime";
import type { ProjectInfo } from "@/lib/tauri";

export function RemoveProjectDialog({ project, onClose }: { project: ProjectInfo; onClose: () => void }) {
  const { t } = useTranslation("nav");
  const deleteProject = useRuntimeStore((s) => s.deleteProject);
  const managedCopy = project.importMode === "copy";
  return <ConfirmDialog
    title={t(managedCopy ? "projects.removeCopyTitle" : "projects.removeTitle", { name: project.name })}
    body={t(managedCopy ? "projects.removeCopyBody" : "projects.removeBody")}
    confirmLabel={t(managedCopy ? "projects.removeCopy" : "projects.remove")}
    onConfirm={() => { void deleteProject(project.id); onClose(); }}
    onCancel={onClose}
  />;
}
