import { afterEach, describe, expect, it, vi } from "vitest";
import { beginJiraExport, listApprovedTasks } from "@/lib/api/task-approval";

type Result = { data: unknown; error: unknown };
type Client = Parameters<typeof listApprovedTasks>[0];

const meetingId = "1c8d3a1f-5e2b-4d4f-8e3b-6a5f4e3d2c1b";
const runId = "2d7e4b2a-6f3c-4e5a-9f4c-5b4a3f2e1d0c";
const taskId = "6bc28f6e-0d7a-4c9e-9d8a-1f0e9d8c7b6a";
const userId = "9f8e7d6c-5b4a-4321-8fed-cba987654321";
const destination = { siteUrl: "https://example.atlassian.net", projectId: "10000" };

function createQuery(result: Result) {
  const query = {
    select: vi.fn((): typeof query => query),
    eq: vi.fn((): typeof query => query),
    order: vi.fn((): typeof query => query),
    maybeSingle: vi.fn(async () => result),
    then(resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) {
      return Promise.resolve(result).then(resolve, reject);
    },
  };
  return query;
}

// A Supabase client that answers each table with its own result and the
// database function with `rpcResult`. The meeting is visible by default.
function fakeClient(results: Record<string, Result> = {}, rpcResult?: Result) {
  const queries: Record<string, ReturnType<typeof createQuery>> = {};
  const supabase = {
    from: vi.fn((table: string) => {
      const fallback = table === "meetings" ? { id: meetingId } : null;
      queries[table] = createQuery(results[table] ?? { data: fallback, error: null });
      return queries[table];
    }),
    rpc: vi.fn(async () => rpcResult ?? { data: null, error: null }),
  };
  return { supabase, client: supabase as unknown as Client, queries };
}

async function expectError(response: unknown, status: number, error: string) {
  expect(response).toBeInstanceOf(Response);
  const res = response as Response;
  expect(res.status).toBe(status);
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await res.json()).toEqual({ error });
}

const ok = (data: unknown): Result => ({ data, error: null });
const failure: Result = { data: null, error: { code: "XX000", message: "secret detail" } };

afterEach(() => {
  vi.restoreAllMocks();
});

describe("listApprovedTasks", () => {
  const approved = {
    id: taskId,
    analysis_run_id: runId,
    title: "Write docs",
    description: null,
    assignee: "Ana",
    due_date: null,
    source_start: null,
    source_end: null,
    revision: 2,
    review_status: "approved",
    created_at: "2026-11-23T10:00:00Z",
    analysis_run: {
      id: runId,
      transcript_version_id: "4fa06d4c-8b5e-4a7c-9b6e-3d2c1b0a9f8e",
      model: "model",
      created_at: "2026-11-23T10:00:00Z",
      transcript_version: { id: "4fa06d4c-8b5e-4a7c-9b6e-3d2c1b0a9f8e", version_number: 1 },
    },
  };

  it("returns 400 for an invalid meeting or analysis run ID without querying", async () => {
    const { supabase, client } = fakeClient();

    await expectError(await listApprovedTasks(client, "abc"), 400, "Invalid meeting ID");
    await expectError(
      await listApprovedTasks(client, meetingId, "abc"),
      400,
      "Invalid analysis run ID",
    );
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it("returns 404 when the meeting is missing or hidden by RLS", async () => {
    const { supabase, client } = fakeClient({ meetings: ok(null) });

    await expectError(await listApprovedTasks(client, meetingId), 404, "Meeting not found");
    expect(supabase.from).toHaveBeenCalledTimes(1);
  });

  it("returns an empty list when the meeting has no approved proposals", async () => {
    const { client } = fakeClient({ task_proposals: ok([]) });
    expect(await listApprovedTasks(client, meetingId)).toEqual([]);
  });

  it("filters by meeting and approved status in the database query", async () => {
    const { supabase, client, queries } = fakeClient({ task_proposals: ok([approved]) });

    expect(await listApprovedTasks(client, meetingId)).toEqual([approved]);
    expect(supabase.from).not.toHaveBeenCalledWith("analysis_runs");
    expect(supabase.rpc).not.toHaveBeenCalled();

    const proposals = queries.task_proposals;
    expect(proposals.select).toHaveBeenCalledWith(
      expect.stringContaining(
        "analysis_run:analysis_runs!inner(id, transcript_version_id, model, created_at," +
          " transcript_version:transcript_versions!inner(id, version_number))",
      ),
    );
    expect(proposals.eq.mock.calls).toEqual([
      ["analysis_run.transcript_version.meeting_id", meetingId],
      ["review_status", "approved"],
    ]);
    expect(proposals.order.mock.calls).toEqual([
      ["created_at", { ascending: false }],
      ["analysis_run_id"],
      ["id"],
    ]);
  });

  it("filters by an analysis run of the meeting", async () => {
    const { client, queries } = fakeClient({
      analysis_runs: ok({ id: runId }),
      task_proposals: ok([approved]),
    });

    expect(await listApprovedTasks(client, meetingId, runId)).toEqual([approved]);
    expect(queries.analysis_runs.eq.mock.calls).toEqual([
      ["id", runId],
      ["transcript_versions.meeting_id", meetingId],
    ]);
    expect(queries.task_proposals.eq).toHaveBeenCalledWith("analysis_run_id", runId);
  });

  it("returns 404 for an analysis run of another meeting", async () => {
    const { supabase, client } = fakeClient({ analysis_runs: ok(null) });

    await expectError(
      await listApprovedTasks(client, meetingId, runId),
      404,
      "Analysis run not found",
    );
    expect(supabase.from).not.toHaveBeenCalledWith("task_proposals");
  });

  it.each([
    ["meetings", "Failed to load meeting", null],
    ["analysis_runs", "Failed to load analysis run", runId],
    ["task_proposals", "Failed to list approved tasks", null],
  ])("returns a generic 500 when the %s query fails", async (table, message, run) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeClient({ analysis_runs: ok({ id: runId }), [table]: failure });

    await expectError(
      await listApprovedTasks(client, meetingId, run),
      500,
      "Internal server error",
    );
    expect(log).toHaveBeenCalledWith(message, expect.objectContaining({ code: "XX000" }));
  });
});

describe("beginJiraExport", () => {
  const snapshot = {
    id: taskId,
    analysis_run_id: runId,
    title: "Write docs",
    description: "REST API",
    assignee: "Ana",
    due_date: "2026-12-01",
    source_start: 3,
    source_end: 8,
    revision: 2,
    review_status: "approved",
    created_at: "2026-11-23T10:00:00Z",
  };

  function reservation(shouldSend: boolean, status: string) {
    return {
      should_send: shouldSend,
      export: {
        id: "7cd39a7f-1e8b-4dae-8e9b-0a9f8e7d6c5b",
        task_id: taskId,
        task_revision: 2,
        jira_site_url: destination.siteUrl,
        jira_project_id: destination.projectId,
        task_snapshot: snapshot,
        status,
        created_by: userId,
        created_at: "2026-11-24T10:00:00Z",
        finished_at: status === "processing" ? null : "2026-11-24T10:00:05Z",
        jira_issue_id: status === "succeeded" ? "10042" : null,
        jira_issue_key: status === "succeeded" ? "M2B-42" : null,
        error_message: status === "unknown" ? "Jira did not respond" : null,
      },
    };
  }

  it("returns 400 for an invalid task ID without calling the database", async () => {
    const { supabase, client } = fakeClient();

    await expectError(await beginJiraExport(client, "abc", 1, destination), 400, "Invalid task ID");
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 0, -1, 1.5, "1", true, [1], 2_147_483_648])(
    "returns 400 for the expected revision %j",
    async (revision) => {
      const { supabase, client } = fakeClient();

      await expectError(
        await beginJiraExport(client, taskId, revision, destination),
        400,
        "Expected revision must be a positive integer",
      );
      expect(supabase.rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    { siteUrl: "", projectId: "10000" },
    { siteUrl: "  ", projectId: "10000" },
    { siteUrl: "https://example.atlassian.net", projectId: " " },
    { siteUrl: undefined, projectId: "10000" },
    { siteUrl: "https://example.atlassian.net", projectId: 10000 },
  ])("returns 400 for the destination %j", async (invalid) => {
    const { supabase, client } = fakeClient();

    await expectError(
      await beginJiraExport(client, taskId, 2, invalid as never),
      400,
      "A Jira site URL and project ID are required",
    );
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("reserves the approved revision and returns the result unchanged", async () => {
    const result = reservation(true, "processing");
    const { supabase, client } = fakeClient({}, ok(result));

    expect(await beginJiraExport(client, taskId, 2, destination)).toEqual(result);
    expect(supabase.from).not.toHaveBeenCalled();
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith("begin_jira_export", {
      p_task_id: taskId,
      p_expected_revision: 2,
      p_jira_site_url: destination.siteUrl,
      p_jira_project_id: destination.projectId,
    });
  });

  it.each(["processing", "unknown", "succeeded"])(
    "returns an existing %s export with should_send false, not as an error",
    async (status) => {
      const result = reservation(false, status);
      const { client } = fakeClient({}, ok(result));

      const reserved = await beginJiraExport(client, taskId, 2, destination);
      expect(reserved).toEqual(result);
      expect(reserved).not.toBeInstanceOf(Response);
    },
  );

  it.each([
    ["22023", "A Jira site URL and project ID are required", 400, "Invalid Jira export request"],
    ["42501", "Authentication required", 401, "Unauthorized"],
    ["PT404", "Task proposal not found", 404, "Task not found"],
    ["PT409", "Task proposal revision conflict", 409, "Task revision conflict"],
    [
      "PT409",
      "Task proposal must be approved before Jira export",
      409,
      "Task must be approved before Jira export",
    ],
    ["PT409", "Something else", 409, "Jira export conflict"],
  ])("maps database error %s (%s) to %i", async (code, message, status, error) => {
    const { client } = fakeClient({}, { data: null, error: { code, message } });
    await expectError(await beginJiraExport(client, taskId, 2, destination), status, error);
  });

  it.each(["XX000", "0A000", "23505"])("returns a generic 500 for database error %s", async (code) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fakeClient({}, { data: null, error: { code, message: "secret detail" } });

    await expectError(
      await beginJiraExport(client, taskId, 2, destination),
      500,
      "Internal server error",
    );
    expect(log).toHaveBeenCalledWith(
      "Failed to begin Jira export",
      expect.objectContaining({ code }),
    );
  });
});
