import { authenticate } from "@/lib/api/auth";
import { loadJiraConnection } from "@/lib/api/jira-connection";
import { isUuid, readJsonObject } from "@/lib/api/request";
import { errorResponse, internalError, jsonResponse } from "@/lib/api/response";
import { createJiraClient } from "@/lib/jira/client";
import { buildJiraConfig, readJiraOptions } from "@/lib/jira/config";
import {
  type RpcError,
  exportTaskToJira,
  parseExportRecord,
  toPublicExport,
} from "@/lib/jira/export-service";
import { loadTaskProjectId } from "@/lib/jira/project";
import { createServiceClient } from "@/lib/supabase/service";

type Context = { params: Promise<{ taskId: string }> };

// A whole export can take a while: up to a few Jira calls of 10 seconds each,
// and a verification of an earlier attempt before them. 60 seconds covers it
// and is allowed on every Vercel plan.
export const maxDuration = 60;

// PostgreSQL INTEGER, the type of task_proposals.revision.
const maxRevision = 2_147_483_647;

// How many exports GET returns. A task has at most one active export, and a
// new one starts only after an earlier one failed, so this is generous.
const maxHistory = 20;

// begin_jira_export raises PT409 for these two reasons.
function conflictMessage(error: RpcError) {
  switch (error.message) {
    case "Task proposal must be approved before Jira export":
      return "Task must be approved before Jira export";
    case "Task proposal revision conflict":
      return "Task revision conflict";
    default:
      return "Jira export conflict";
  }
}

// Exports an approved task to Jira. The body is { expected_revision }, the
// revision the user approved. Any project member may export.
//
// The begin_jira_export database function checks membership, the revision
// and the approval, locks the task against edits and allows one active
// export per task. It runs as the user. The result is recorded with
// finish_jira_export, which only the service role may call, so a user cannot
// claim an export succeeded. The Jira site, project key and credentials are
// the project's saved Jira settings (loadJiraConnection), never anything from
// the request.
//
// Returns 201 with the new export, or 200 with the export that already
// exists. When Jira did not confirm the result, it returns 200 with an export
// whose status is "unknown": the next request verifies it in Jira before it
// creates anything. Errors: 409 for a task that is not approved, a revision
// conflict or an export in progress, 422 when Jira is not configured and 502
// when Jira rejects the task. See lib/jira/export-service.ts for the flow.
export async function POST(request: Request, { params }: Context) {
  const auth = await authenticate();
  if (auth instanceof Response) return auth;

  const { taskId } = await params;
  if (!isUuid(taskId)) return errorResponse(400, "Invalid task ID");

  const body = await readJsonObject(request);
  if (body instanceof Response) return body;

  if (Object.keys(body).some((key) => key !== "expected_revision")) {
    return errorResponse(400, "Request body must contain only expected_revision");
  }

  const expectedRevision = body.expected_revision;
  if (
    typeof expectedRevision !== "number" ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 1 ||
    expectedRevision > maxRevision
  ) {
    return errorResponse(400, "expected_revision must be a positive integer");
  }

  // The project is found as the user, so a task that is not theirs is a 404
  // before anything about the Jira setup is revealed.
  const projectId = await loadTaskProjectId(auth.supabase, taskId);
  if (projectId instanceof Response) return projectId;

  // 404 for a non-member, 422 when Jira is not set up or the saved token
  // cannot be read, 500 when the encryption key is missing.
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

  // Checked before anything is changed, so a missing key cannot leave an
  // export started that nobody can finish.
  let serviceClient: ReturnType<typeof createServiceClient>;
  try {
    serviceClient = createServiceClient();
  } catch {
    console.error("Jira export is unavailable", {
      variables: ["SUPABASE_SERVICE_ROLE_KEY"],
    });
    return errorResponse(503, "Jira export is unavailable");
  }

  const outcome = await exportTaskToJira(taskId, expectedRevision, {
    config,
    jira: createJiraClient(config),
    beginExport: (args) => auth.supabase.rpc("begin_jira_export", args),
    finishExport: (args) => serviceClient.rpc("finish_jira_export", args),
  });

  switch (outcome.kind) {
    case "exported":
      return jsonResponse(
        { export: toPublicExport(outcome.export) },
        outcome.created ? 201 : 200,
      );
    case "in_progress":
      return errorResponse(409, "Jira export is already in progress");
    case "manual_verification":
      return errorResponse(409, "Previous Jira export needs manual verification");
    case "rejected":
      if (outcome.reason === "rate_limited") {
        return errorResponse(503, "Jira is rate limiting requests, try again later");
      }
      return errorResponse(
        502,
        outcome.reason === "unauthorized"
          ? "Jira refused the configured credentials"
          : "Jira rejected the task",
      );
    case "unknown":
      return jsonResponse({ export: toPublicExport(outcome.export) });
    case "database_error": {
      if (outcome.stage === "finish") {
        return internalError("Failed to record Jira export", outcome.error);
      }
      switch (outcome.error.code) {
        // The database rejected the task ID or revision.
        case "22023":
          return errorResponse(400, "Invalid task ID or revision");
        // The session ended after the check above.
        case "42501":
          return errorResponse(401, "Unauthorized");
        // The task does not exist or the user is not a project member.
        case "PT404":
          return errorResponse(404, "Task not found");
        case "PT409":
          return errorResponse(409, conflictMessage(outcome.error));
      }
      return internalError("Failed to start Jira export", outcome.error);
    }
    case "invalid_response":
      return internalError("Unexpected Jira export response", outcome.kind);
  }
}

// Returns { export, exports }: the Jira exports of the task, newest first,
// and the latest one on its own (null when there is none). Failed attempts
// stay in the list with their reason. Members read them under RLS, so nothing
// else is exposed.
export async function GET(_request: Request, { params }: Context) {
  const auth = await authenticate();
  if (auth instanceof Response) return auth;

  const { taskId } = await params;
  if (!isUuid(taskId)) return errorResponse(400, "Invalid task ID");

  const task = await auth.supabase
    .from("task_proposals")
    .select("id")
    .eq("id", taskId)
    .maybeSingle();

  if (task.error) return internalError("Failed to load task", task.error);
  if (!task.data) return errorResponse(404, "Task not found");

  const { data, error } = await auth.supabase
    .from("jira_exports")
    .select(
      "id, task_id, task_revision, jira_site_url, jira_project_id, status, created_at, finished_at, jira_issue_id, jira_issue_key, error_message",
    )
    .eq("task_id", taskId)
    .order("created_at", { ascending: false })
    .limit(maxHistory);

  if (error) return internalError("Failed to load Jira exports", error);

  const exports = [];
  for (const row of data ?? []) {
    const record = parseExportRecord(row);
    if (!record) {
      return internalError("Unexpected Jira export row", { id: taskId });
    }
    exports.push(toPublicExport(record));
  }

  return jsonResponse({ export: exports[0] ?? null, exports });
}