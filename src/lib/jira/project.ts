import { isUuid } from "@/lib/api/request";
import { errorResponse, internalError } from "@/lib/api/response";
import type { createClient } from "@/lib/supabase/server";

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

// PostgREST returns a to-one relation as an object, and as an array in some
// versions, so both are accepted.
function first(value: unknown): Record<string, unknown> | null {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === "object" && item !== null
    ? (item as Record<string, unknown>)
    : null;
}

// Finds the project a task belongs to: task_proposals.analysis_run_id →
// analysis_runs.transcript_version_id → transcript_versions.meeting_id →
// meetings.project_id. The query runs as the signed-in user, so RLS shows the
// task only to members of its project; for anyone else this is a 404. Returns
// the project ID, or a 404 or 500 response.
export async function loadTaskProjectId(
  supabase: SupabaseClient,
  taskId: string,
): Promise<string | Response> {
  const { data, error } = await supabase
    .from("task_proposals")
    .select("analysis_runs(transcript_versions(meetings(project_id)))")
    .eq("id", taskId)
    .maybeSingle();

  if (error) return internalError("Failed to load task", error);
  if (!data) return errorResponse(404, "Task not found");

  const run = first((data as Record<string, unknown>).analysis_runs);
  const version = first(run?.transcript_versions);
  const meeting = first(version?.meetings);
  const projectId = meeting?.project_id;

  // A visible task always has a project, so this is not a missing task.
  if (!isUuid(projectId)) {
    return internalError("Unexpected task row", { taskId });
  }

  return projectId;
}