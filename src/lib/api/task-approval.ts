import { isUuid } from "@/lib/api/request";
import { errorResponse, internalError } from "@/lib/api/response";
import type { createClient } from "@/lib/supabase/server";

// Task approval rule for Jira export (SRS: only approved tasks reach Jira).
//
// The rule is enforced by the begin_jira_export database function, which in
// one transaction checks membership, the revision and the approval, reserves
// the export and stores a snapshot of the approved task. A task that is not
// approved gets no reservation, so it can never be sent to Jira.
//
// The Jira export route (POST /api/tasks/{taskId}/jira) calls the function
// through lib/jira/export-service.ts, which also reconciles "processing" and
// "unknown" exports, and answers its errors with beginJiraExportError. So
// every caller gets the same 409 for a task that is not approved or changed.

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

// PostgreSQL INTEGER, the type of task_proposals.revision.
const maxRevision = 2_147_483_647;

const taskColumns = [
  "id",
  "analysis_run_id",
  "title",
  "description",
  "assignee",
  "due_date",
  "source_start",
  "source_end",
  "revision",
  "review_status",
  "created_at",
  "analysis_run:analysis_runs!inner(id, transcript_version_id, model, created_at," +
    " transcript_version:transcript_versions!inner(id, version_number))",
].join(", ");

export type TaskProposal = {
  id: string;
  analysis_run_id: string;
  title: string;
  description: string | null;
  assignee: string | null;
  due_date: string | null;
  source_start: number | null;
  source_end: number | null;
  revision: number;
  review_status: "pending_review" | "approved" | "rejected";
  created_at: string;
};

export type ApprovedTask = TaskProposal & {
  review_status: "approved";
  analysis_run: {
    id: string;
    transcript_version_id: string;
    model: string;
    created_at: string;
    transcript_version: { id: string; version_number: number };
  };
};

// A public.jira_exports row.
export type JiraExport = {
  id: string;
  task_id: string;
  task_revision: number;
  jira_site_url: string;
  jira_project_id: string;
  // The task as it was approved; the Jira issue is created from this.
  task_snapshot: TaskProposal;
  status: "processing" | "succeeded" | "failed" | "unknown";
  created_by: string;
  created_at: string;
  finished_at: string | null;
  jira_issue_id: string | null;
  jira_issue_key: string | null;
  error_message: string | null;
};

// The begin_jira_export result, unchanged. should_send is true only for the
// request that created this reservation; false means an earlier request
// already reserved the task (processing, unknown or succeeded) and no new
// Jira issue may be created.
export type JiraExportReservation = {
  should_send: boolean;
  export: JiraExport;
};

export type JiraDestination = { siteUrl: string; projectId: string };

// Lists the approved task proposals of a meeting, optionally of one analysis
// run, in the same shape and order as GET /api/meetings/{meetingId}/tasks.
// Returns a 400 or 404 response for an invalid or inaccessible meeting or run.
//
// These are candidates for export only: a task can be edited or rejected
// after this read. Only beginJiraExport decides whether a task may be sent.
export async function listApprovedTasks(
  supabase: SupabaseClient,
  meetingId: string,
  analysisRunId: string | null = null,
): Promise<ApprovedTask[] | Response> {
  if (!isUuid(meetingId)) return errorResponse(400, "Invalid meeting ID");
  if (analysisRunId !== null && !isUuid(analysisRunId)) {
    return errorResponse(400, "Invalid analysis run ID");
  }

  // RLS hides meetings of projects the user is not a member of.
  const meeting = await supabase
    .from("meetings")
    .select("id")
    .eq("id", meetingId)
    .maybeSingle();

  if (meeting.error) return internalError("Failed to load meeting", meeting.error);
  if (!meeting.data) return errorResponse(404, "Meeting not found");

  if (analysisRunId !== null) {
    const run = await supabase
      .from("analysis_runs")
      .select("id, transcript_versions!inner(meeting_id)")
      .eq("id", analysisRunId)
      .eq("transcript_versions.meeting_id", meetingId)
      .maybeSingle();

    if (run.error) return internalError("Failed to load analysis run", run.error);
    if (!run.data) return errorResponse(404, "Analysis run not found");
  }

  let query = supabase
    .from("task_proposals")
    .select(taskColumns)
    .eq("analysis_run.transcript_version.meeting_id", meetingId)
    .eq("review_status", "approved");
  if (analysisRunId !== null) query = query.eq("analysis_run_id", analysisRunId);

  const { data, error } = await query
    .order("created_at", { ascending: false })
    .order("analysis_run_id")
    .order("id");

  if (error) return internalError("Failed to list approved tasks", error);
  return data as unknown as ApprovedTask[];
}

// Reserves an approved task revision for Jira export, or returns the
// existing reservation. This writes to the database: call it only when the
// user asks to export, right before creating the Jira issue, and never as a
// read-only approval check.
//
// Returns a response for errors: 400 invalid input, 401 no session, 404
// missing or inaccessible task, 409 task not approved or changed after the
// expected revision, 500 otherwise.
export async function beginJiraExport(
  supabase: SupabaseClient,
  taskId: string,
  expectedRevision: unknown,
  destination: JiraDestination,
): Promise<JiraExportReservation | Response> {
  if (!isUuid(taskId)) return errorResponse(400, "Invalid task ID");

  if (
    typeof expectedRevision !== "number" ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 1 ||
    expectedRevision > maxRevision
  ) {
    return errorResponse(400, "Expected revision must be a positive integer");
  }

  const { siteUrl, projectId } = destination;
  if (
    typeof siteUrl !== "string" ||
    siteUrl.trim() === "" ||
    typeof projectId !== "string" ||
    projectId.trim() === ""
  ) {
    return errorResponse(400, "A Jira site URL and project ID are required");
  }

  const { data, error } = await supabase.rpc("begin_jira_export", {
    p_task_id: taskId,
    p_expected_revision: expectedRevision,
    p_jira_site_url: siteUrl,
    p_jira_project_id: projectId,
  });

  if (error) return beginJiraExportError(error);

  return data as JiraExportReservation;
}

// Maps a begin_jira_export error to the API response: 400 invalid input,
// 401 no session, 404 missing or inaccessible task, 409 task not approved or
// changed after the expected revision, 500 otherwise.
export function beginJiraExportError(error: { code?: string; message?: string }) {
  switch (error.code) {
    // The database rejected the task ID, revision or destination.
    case "22023":
      return errorResponse(400, "Invalid Jira export request");
    // The session ended before the call.
    case "42501":
      return errorResponse(401, "Unauthorized");
    // The task does not exist or the user is not a project member.
    case "PT404":
      return errorResponse(404, "Task not found");
    case "PT409":
      switch (error.message) {
        case "Task proposal must be approved before Jira export":
          return errorResponse(409, "Task must be approved before Jira export");
        case "Task proposal revision conflict":
          return errorResponse(409, "Task revision conflict");
        default:
          return errorResponse(409, "Jira export conflict");
      }
  }
  return internalError("Failed to begin Jira export", error);
}
