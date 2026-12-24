import { useEffect, useState } from "react";
import type { WorkflowEvent } from "@ai4s/sdk";
import { useTaskStore } from "./tasks";
import { getWorkflowClient } from "./workflow";

export type TraceEvent = Omit<WorkflowEvent, "sequence"> & { title: string; sequence: number | null };

type TraceSource = { runId: string; dir: string; title: string; status?: string; endedAt?: number };
const eventPageSize = 1000;

export function useWorkflowTrace(sessionId: string, workspace?: string): { events: TraceEvent[]; loading?: boolean; error?: string } {
  const sources = useTaskStore((state) => JSON.stringify(state.tasks.flatMap((task): TraceSource[] => {
    const dir = task.workspace || workspace;
    if (task.kind !== "workflow" || task.sessionId !== sessionId || !task.runId || !dir) return [];
    return [{ runId: task.runId, dir, title: task.title, ...(task.lane === "ended" ? { status: task.status, endedAt: task.updatedAt } : {}) }];
  })));
  const [snapshot, setSnapshot] = useState<{ sources: string; events: TraceEvent[]; error?: string }>();
  useEffect(() => {
    const runs = JSON.parse(sources) as TraceSource[];
    if (!runs.length) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const cursors = new Map<string, number>();
    const records = new Map<string, TraceEvent>();
    const terminalEvents = new Set<string>();
    const sync = async () => {
      const replies = await Promise.allSettled(runs.map(async ({ runId, dir, title, status, endedAt }) => {
        const client = getWorkflowClient(dir);
        if (!client) return;
        let cursor = cursors.get(runId) ?? 0;
        while (current) {
          const entries = await client.events(runId, cursor);
          if (!current) return;
          const previous = cursor;
          for (const entry of entries) {
            if (entry.runId !== runId) continue;
            records.set(runId + ":" + entry.sequence, { ...entry, title });
            cursor = Math.max(cursor, entry.sequence);
            if (entry.kind === "run." + status) terminalEvents.add(runId);
          }
          cursors.set(runId, cursor);
          if (entries.length < eventPageSize || cursor === previous) break;
        }
        const statusKey = runId + ":status";
        if (status && endedAt && !terminalEvents.has(runId)) {
          records.set(statusKey, { schemaVersion: 1, runId, title, sequence: null, timestamp: endedAt, kind: "run." + status, message: "", nodeId: null, attemptId: null });
        } else records.delete(statusKey);
      }));
      if (!current) return;
      const failure = replies.find((reply) => reply.status === "rejected");
      setSnapshot({ sources, events: [...records.values()].sort((left, right) => left.timestamp - right.timestamp || (left.sequence ?? Infinity) - (right.sequence ?? Infinity)), error: failure ? String(failure.reason) : undefined });
      if (failure || runs.some((run) => !run.status)) timer = setTimeout(() => void sync(), 3500);
    };
    void sync();
    return () => { current = false; clearTimeout(timer); };
  }, [sources]);
  return snapshot?.sources === sources ? snapshot : { events: [], loading: sources !== "[]" };
}
