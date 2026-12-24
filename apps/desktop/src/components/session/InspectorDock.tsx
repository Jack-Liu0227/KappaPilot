import { useCallback } from "react";
import { create } from "zustand";
import { findLeaf, isDockedOn, leaves, useLayoutStore } from "@/lib/layout";

const useHosts = create<{ nodes: Record<string, HTMLDivElement> }>(() => ({ nodes: {} }));

export function InspectorDock({ leafId }: { leafId: string }) {
  const register = useCallback((node: HTMLDivElement | null) => {
    useHosts.setState(({ nodes }) => {
      const next = { ...nodes };
      if (node) next[leafId] = node;
      else delete next[leafId];
      return { nodes: next };
    });
  }, [leafId]);
  return <div ref={register} data-inspector-dock={leafId} className="absolute inset-0 z-10 bg-surface empty:hidden [&:not(:empty)+div]:hidden" />;
}

export function useInspectorDock(ownerId: string, sessionId: string | null | undefined, enabled: boolean) {
  const dockId = useLayoutStore((state) => {
    if (!enabled || !sessionId) return undefined;
    const tree = state.groups.find((group) => group.tree && findLeaf(group.tree, ownerId))?.tree;
    if (!tree) return undefined;
    const panes = leaves(tree);
    return panes.find((pane) => pane.artifact && pane.sessionId === sessionId &&
      panes.filter((owner) => !owner.artifact && owner.sessionId === sessionId && isDockedOn(tree, owner.id, pane.id, "right")).pop()?.id === ownerId)?.id;
  });
  return useHosts((state) => dockId ? state.nodes[dockId] : undefined);
}
