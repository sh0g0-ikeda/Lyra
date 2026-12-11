import type { AgentRun } from "@/lib/agentApi";

const terminalRunStatuses = new Set<AgentRun["status"]>([
  "completed",
  "partially_completed",
  "failed",
  "cancelled",
]);

export function canAdoptCandidateForRun(run: AgentRun | undefined): boolean {
  if (run === undefined) return false;
  return (
    (run.status === "waiting_user" && run.wait_reason === "image_adoption") ||
    terminalRunStatuses.has(run.status)
  );
}
