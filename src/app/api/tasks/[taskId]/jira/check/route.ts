import { authenticate } from "@/lib/api/auth";
import { loadJiraConnection } from "@/lib/api/jira-connection";
import { isUuid } from "@/lib/api/request";
import { errorResponse, internalError, jsonResponse } from "@/lib/api/response";
import { createJiraClient } from "@/lib/jira/client";
import { buildJiraConfig, readJiraOptions } from "@/lib/jira/config";
import {
  checkExistingExport,
  parseExportRecord,
  toPublicExport,
} from "@/lib/jira/export-service";
import { loadTaskProjectId } from "@/lib/jira/project";
import { createServiceClient } from "@/lib/supabase/service";

type Context = { params: Promise<{ taskId: string }> };

// Up to two Jira searches with a pause between them.
export const maxDuration = 60;

const exportColumns =
  "id, task_id, task_revision, jira_site_url, jira_project_id, status, created_at, finished_at, jira_issue_id, jira_issue_key, error_message";

// Checks the latest Jira export of a task ("Провери"). It never calls
// begin_jira_export and never creates a Jira issue: a processing or unknown
// export is looked up in Jira by its label (lib/jira/export-service.ts), and
// a found issue is recorded as succeeded. An empty search is no proof that
// no issue exists, so the export then stays unknown.
//
// Returns 200 with { export }: the latest export after the check, or null
// when the task has none. A failed export means the task may be sent again.
// Errors: 409 when the export was made for another Jira site or project,
// 422 when Jira is not configured.
export async function POST(_request: Request, { params }: Context) {
  const auth = await authenticate();
  if (auth instanceof Response) return auth;

  const { taskId } = await params;
  if (!isUuid(taskId)) return errorResponse(400, "Invalid task ID");

  // 404 for a task the user cannot see.
  const projectId = await loadTaskProjectId(auth.supabase, taskId);
  if (projectId instanceof Response) return projectId;

  // A task has at most one processing, unknown or succeeded export, and it is
  // always the newest one: a new export starts only after a failed one.
  const latest = await auth.supabase
    .from("jira_exports")
    .select(exportColumns)
    .eq("task_id", taskId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (latest.error) return internalError("Failed to load Jira export", latest.error);
  if (!latest.data) return jsonResponse({ export: null });

  const record = parseExportRecord(latest.data);
  if (!record) return internalError("Unexpected Jira export row", { id: taskId });

  // Nothing to check in Jira.
  if (record.status === "succeeded" || record.status === "failed") {
    return jsonResponse({ export: toPublicExport(record) });
  }

  const connection = await loadJiraConnection(auth.supabase, projectId);
  if (connection instanceof Response) return connection;

  const loaded = readJiraOptions();
  if (!loaded.ok) {
    console.error("Jira export is unavailable", { variables: loaded.invalid });
    return errorResponse(503, "Jira export is unavailable");
  }

  const built = buildJiraConfig(connection, loaded.options);
  if (!built.ok) {
    console.error("Jira is not configured", { fields: built.invalid });
    return errorResponse(422, "Jira is not configured");
  }
  const config = built.config;

  let serviceClient: ReturnType<typeof createServiceClient>;
  try {
    serviceClient = createServiceClient();
  } catch {
    console.error("Jira export is unavailable", {
      variables: ["SUPABASE_SERVICE_ROLE_KEY"],
    });
    return errorResponse(503, "Jira export is unavailable");
  }

  const outcome = await checkExistingExport(record, {
    config,
    jira: createJiraClient(config),
    finishExport: (args) => serviceClient.rpc("finish_jira_export", args),
  });

  switch (outcome.kind) {
    case "exported":
    case "unknown":
      return jsonResponse({ export: toPublicExport(outcome.export) });
    case "in_progress":
      return jsonResponse({ export: toPublicExport(record) });
    case "manual_verification":
      return errorResponse(409, "Previous Jira export needs manual verification");
    case "database_error":
      return internalError("Failed to record Jira export", outcome.error);
    default:
      return internalError("Unexpected Jira export response", outcome.kind);
  }
}
