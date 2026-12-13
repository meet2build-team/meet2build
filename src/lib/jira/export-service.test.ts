import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JiraRequestError } from "@/lib/jira/errors";
import {
  type ExportDeps,
  type ExportRecord,
  exportTaskToJira,
  parseExportRecord,
  recheckDelayMs,
  settleMs,
  toPublicExport,
} from "@/lib/jira/export-service";

const taskId = "0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";
const exportId = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const siteUrl = "https://example.atlassian.net";
const now = Date.parse("2026-11-30T12:00:00Z");

const snapshot = {
  id: taskId,
  analysis_run_id: "1c8d3a1f-5e2b-4d4f-8e3b-6a5f4e3d2c1b",
  title: "Send the report",
  description: "Include the numbers.",
  assignee: null,
  due_date: null,
  source_start: 0,
  source_end: 10,
  revision: 2,
  review_status: "approved",
};

function record(overrides: Partial<ExportRecord> = {}): ExportRecord {
  return {
    id: exportId,
    task_id: taskId,
    task_revision: 2,
    jira_site_url: siteUrl,
    jira_project_id: "M2B",
    task_snapshot: snapshot,
    status: "processing",
    created_at: new Date(now).toISOString(),
    finished_at: null,
    jira_issue_id: null,
    jira_issue_key: null,
    error_message: null,
    ...overrides,
  };
}

// The age of a row, as created_at.
function ago(ms: number) {
  return new Date(now - ms).toISOString();
}

type Begin = { should_send: boolean; export: ExportRecord };
type RpcReply = {
  data: unknown;
  error: { code?: string; message?: string } | null;
};

function setup(...begins: (Begin | { error: { code: string; message: string } })[]) {
  const jira = {
    createIssue: vi.fn(),
    findIssuesByLabel: vi.fn(),
  };
  const sleep = vi.fn(async (_ms: number) => {});
  const beginExport = vi.fn(async (): Promise<RpcReply> => {
    const next = begins.shift();
    if (!next) throw new Error("No begin result left");
    return "error" in next
      ? { data: null, error: next.error }
      : { data: next, error: null };
  });
  // Echoes the finished row, like finish_jira_export.
  const finishExport = vi.fn(async (args: Record<string, unknown>): Promise<RpcReply> => ({
    data: record({
      status: args.p_status as ExportRecord["status"],
      jira_issue_id: args.p_jira_issue_id as string | null,
      jira_issue_key: args.p_jira_issue_key as string | null,
      error_message: args.p_error_message as string | null,
      finished_at: new Date(now).toISOString(),
    }),
    error: null,
  }));
  const deps = {
    config: {
      siteUrl,
      projectKey: "M2B",
      issueType: "Task",
      setDueDate: false,
    },
    jira,
    beginExport,
    finishExport,
    now: () => now,
    sleep,
  } satisfies ExportDeps;

  return { deps, jira, beginExport, finishExport, sleep };
}

function rejected(reason: "invalid" | "unauthorized" | "rate_limited", status: number) {
  return new JiraRequestError({ outcome: "rejected", reason, status });
}

const ambiguous = () => new JiraRequestError({ outcome: "ambiguous", status: 503 });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a new export", () => {
  it("creates the issue and records the success", async () => {
    const { deps, jira, beginExport, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockResolvedValue({ id: "10042", key: "PROJ-7" });

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(beginExport).toHaveBeenCalledWith({
      p_task_id: taskId,
      p_expected_revision: 2,
      p_jira_site_url: siteUrl,
      p_jira_project_id: "M2B",
    });
    expect(jira.createIssue).toHaveBeenCalledTimes(1);
    expect(jira.createIssue.mock.calls[0][0].fields).toMatchObject({
      project: { key: "M2B" },
      summary: "Send the report",
    });
    expect(finishExport).toHaveBeenCalledWith({
      p_export_id: exportId,
      p_status: "succeeded",
      p_jira_issue_id: "10042",
      p_jira_issue_key: "PROJ-7",
      p_error_message: null,
      p_verified_no_issue: false,
    });
    expect(outcome).toMatchObject({
      kind: "exported",
      created: true,
      export: { status: "succeeded", jira_issue_key: "PROJ-7" },
    });
  });

  it("sends nothing from the transcript to Jira", async () => {
    const { deps, jira } = setup({
      should_send: true,
      export: record({
        task_snapshot: { ...snapshot, transcript: "secret meeting text" },
      }),
    });
    jira.createIssue.mockResolvedValue({ id: "1", key: "PROJ-1" });

    await exportTaskToJira(taskId, 2, deps);

    expect(JSON.stringify(jira.createIssue.mock.calls)).not.toContain(
      "secret meeting text",
    );
  });

  it("records a rejection by Jira as failed with a safe message", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockRejectedValue(rejected("invalid", 400));

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({
        p_status: "failed",
        p_error_message: "Jira rejected the issue (HTTP 400)",
        p_verified_no_issue: false,
      }),
    );
    expect(outcome).toMatchObject({ kind: "rejected", reason: "invalid" });
    // Nothing was created, so there is nothing to look for.
    expect(jira.findIssuesByLabel).not.toHaveBeenCalled();
  });

  it.each([
    ["unauthorized", 401],
    ["rate_limited", 429],
  ] as const)("records a %s rejection as failed", async (reason, status) => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockRejectedValue(rejected(reason, status));

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({ p_status: "failed" }),
    );
    expect(outcome).toMatchObject({ kind: "rejected", reason });
  });

  it("records the issue when a lost reply is found by its label", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockRejectedValue(ambiguous());
    jira.findIssuesByLabel.mockResolvedValue([{ id: "10042", key: "PROJ-7" }]);

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(jira.findIssuesByLabel).toHaveBeenCalledWith(
      `m2b-${taskId}`,
    );
    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({
        p_status: "succeeded",
        p_jira_issue_key: "PROJ-7",
      }),
    );
    expect(outcome).toMatchObject({ kind: "exported", created: true });
  });

  it("leaves the export unknown and creates nothing twice when the search finds nothing", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockRejectedValue(ambiguous());
    jira.findIssuesByLabel.mockResolvedValue([]);

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(jira.createIssue).toHaveBeenCalledTimes(1);
    expect(finishExport).toHaveBeenCalledTimes(1);
    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({
        p_status: "unknown",
        p_error_message: "Jira did not confirm the request (HTTP 503)",
        p_verified_no_issue: false,
      }),
    );
    expect(outcome).toMatchObject({
      kind: "unknown",
      export: { status: "unknown" },
    });
  });

  it("leaves the export unknown when the search fails too", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockRejectedValue(new TypeError("fetch failed"));
    jira.findIssuesByLabel.mockRejectedValue(ambiguous());

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(jira.createIssue).toHaveBeenCalledTimes(1);
    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({
        p_status: "unknown",
        p_error_message: "Jira did not confirm the request",
      }),
    );
    expect(outcome.kind).toBe("unknown");
  });

  it("fails an export whose task data cannot be read, without calling Jira", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record({ task_snapshot: { title: 5 } }),
    });

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({ p_status: "failed" }),
    );
    expect(outcome).toMatchObject({ kind: "rejected", reason: "invalid" });
  });

  it("tries to record a success twice and then reports the problem", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockResolvedValue({ id: "10042", key: "PROJ-7" });
    finishExport.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "db down" },
    });

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport).toHaveBeenCalledTimes(2);
    expect(outcome).toMatchObject({ kind: "database_error", stage: "finish" });
    // The key is logged so the issue can be matched to the export later.
    expect(console.error).toHaveBeenCalledWith(
      "Jira issue created but the export was not recorded",
      { exportId, issueKey: "PROJ-7" },
    );
  });

  it("does not retry when the database rejects the result", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: true,
      export: record(),
    });
    jira.createIssue.mockResolvedValue({ id: "1", key: "PROJ-1" });
    finishExport.mockResolvedValue({
      data: null,
      error: { code: "PT409", message: "Jira export is already finalized" },
    });

    await exportTaskToJira(taskId, 2, deps);
    expect(finishExport).toHaveBeenCalledTimes(1);
  });
});

describe("begin_jira_export failures", () => {
  it("returns the database error without calling Jira", async () => {
    const { deps, jira } = setup({
      error: { code: "PT409", message: "Task proposal revision conflict" },
    });

    expect(await exportTaskToJira(taskId, 2, deps)).toEqual({
      kind: "database_error",
      stage: "begin",
      error: { code: "PT409", message: "Task proposal revision conflict" },
    });
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it("reports a thrown error as a database error", async () => {
    const { deps, beginExport } = setup();
    beginExport.mockRejectedValue(new Error("network"));

    expect(await exportTaskToJira(taskId, 2, deps)).toMatchObject({
      kind: "database_error",
      stage: "begin",
    });
  });

  it("reports an unexpected reply", async () => {
    const { deps, beginExport } = setup();
    beginExport.mockResolvedValue({ data: { should_send: "yes" }, error: null });

    expect(await exportTaskToJira(taskId, 2, deps)).toEqual({
      kind: "invalid_response",
    });
  });
});

describe("an existing export", () => {
  it("returns a succeeded export without calling Jira", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({
        status: "succeeded",
        jira_issue_id: "10042",
        jira_issue_key: "PROJ-7",
      }),
    });

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(outcome).toMatchObject({ kind: "exported", created: false });
    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(jira.findIssuesByLabel).not.toHaveBeenCalled();
    expect(finishExport).not.toHaveBeenCalled();
  });

  it("reports a recent processing export as in progress", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({ created_at: ago(5_000) }),
    });

    expect(await exportTaskToJira(taskId, 2, deps)).toEqual({
      kind: "in_progress",
    });
    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(jira.findIssuesByLabel).not.toHaveBeenCalled();
    expect(finishExport).not.toHaveBeenCalled();
  });

  it("settles an abandoned export when the search finds its issue", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({ created_at: ago(settleMs + 1_000) }),
    });
    jira.findIssuesByLabel.mockResolvedValue([{ id: "10042", key: "PROJ-7" }]);

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport.mock.calls.map(([args]: [Record<string, unknown>]) => args.p_status)).toEqual([
      "unknown",
      "succeeded",
    ]);
    expect(outcome).toMatchObject({ kind: "exported", created: false });
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it("frees a task whose abandoned export is proven empty, then exports it", async () => {
    const { deps, jira, finishExport, beginExport, sleep } = setup(
      {
        should_send: false,
        export: record({ created_at: ago(settleMs + 1_000) }),
      },
      { should_send: true, export: record({ id: "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c" }) },
    );
    jira.findIssuesByLabel.mockResolvedValue([]);
    jira.createIssue.mockResolvedValue({ id: "10043", key: "PROJ-8" });

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport.mock.calls.map(([args]: [Record<string, unknown>]) => args.p_status)).toEqual([
      "unknown",
      "failed",
      "succeeded",
    ]);
    expect(finishExport.mock.calls[1][0].p_verified_no_issue).toBe(true);
    // The search is repeated once after a pause before the attempt is failed.
    expect(jira.findIssuesByLabel).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(recheckDelayMs);
    expect(beginExport).toHaveBeenCalledTimes(2);
    expect(jira.createIssue).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "exported", created: true });
  });

  it("settles an unknown export when the search finds the issue, however recent", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({ status: "unknown", created_at: ago(10_000) }),
    });
    jira.findIssuesByLabel.mockResolvedValue([{ id: "10042", key: "PROJ-7" }]);

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({
        p_status: "succeeded",
        p_jira_issue_key: "PROJ-7",
      }),
    );
    expect(outcome).toMatchObject({ kind: "exported", created: false });
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it("searches again after a pause when the first search finds nothing", async () => {
    const { deps, jira, finishExport, sleep } = setup({
      should_send: false,
      export: record({ status: "unknown", created_at: ago(10_000) }),
    });
    jira.findIssuesByLabel
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "10042", key: "PROJ-7" }]);

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(recheckDelayMs);
    expect(jira.findIssuesByLabel).toHaveBeenCalledTimes(2);
    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({
        p_status: "succeeded",
        p_jira_issue_key: "PROJ-7",
      }),
    );
    expect(outcome).toMatchObject({ kind: "exported", created: false });
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it("does not search again after a pause when the first search finds the issue", async () => {
    const { deps, jira, sleep } = setup({
      should_send: false,
      export: record({ status: "unknown", created_at: ago(10_000) }),
    });
    jira.findIssuesByLabel.mockResolvedValue([{ id: "10042", key: "PROJ-7" }]);

    await exportTaskToJira(taskId, 2, deps);

    expect(sleep).not.toHaveBeenCalled();
    expect(jira.findIssuesByLabel).toHaveBeenCalledTimes(1);
  });

  it("fails a recent unknown export after two empty searches and exports again", async () => {
    const { deps, jira, finishExport, beginExport } = setup(
      {
        should_send: false,
        export: record({ status: "unknown", created_at: ago(5_000) }),
      },
      { should_send: true, export: record({ id: "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c" }) },
    );
    jira.findIssuesByLabel.mockResolvedValue([]);
    jira.createIssue.mockResolvedValue({ id: "10043", key: "PROJ-8" });

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(finishExport.mock.calls[0][0]).toMatchObject({
      p_status: "failed",
      p_verified_no_issue: true,
    });
    expect(beginExport).toHaveBeenCalledTimes(2);
    expect(jira.createIssue).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({ kind: "exported", created: true });
  });

  it("keeps an unknown export unknown when the second search fails", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({ status: "unknown", created_at: ago(10_000) }),
    });
    jira.findIssuesByLabel
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(ambiguous());

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(outcome).toMatchObject({ kind: "unknown" });
    expect(finishExport).not.toHaveBeenCalled();
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it("keeps an unknown export unknown when the search fails", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({ status: "unknown", created_at: ago(settleMs * 5) }),
    });
    jira.findIssuesByLabel.mockRejectedValue(ambiguous());

    const outcome = await exportTaskToJira(taskId, 2, deps);

    expect(outcome).toMatchObject({ kind: "unknown" });
    expect(finishExport).not.toHaveBeenCalled();
    expect(jira.createIssue).not.toHaveBeenCalled();
  });

  it("verifies an old unknown export is empty before it exports again", async () => {
    const { deps, jira, finishExport } = setup(
      {
        should_send: false,
        export: record({ status: "unknown", created_at: ago(settleMs * 2) }),
      },
      { should_send: true, export: record({ id: "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c" }) },
    );
    jira.findIssuesByLabel.mockResolvedValue([]);
    jira.createIssue.mockResolvedValue({ id: "10043", key: "PROJ-8" });

    await exportTaskToJira(taskId, 2, deps);

    // The search ran before the new issue was created.
    expect(jira.findIssuesByLabel.mock.invocationCallOrder[0]).toBeLessThan(
      jira.createIssue.mock.invocationCallOrder[0],
    );
    expect(finishExport.mock.calls[0][0]).toMatchObject({
      p_status: "failed",
      p_verified_no_issue: true,
      p_error_message: "Verified in Jira that the previous attempt created no issue",
    });
  });

  it("records the oldest issue when a search finds more than one", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({ status: "unknown", created_at: ago(10_000) }),
    });
    jira.findIssuesByLabel.mockResolvedValue([
      { id: "10042", key: "PROJ-7" },
      { id: "10050", key: "PROJ-9" },
    ]);

    await exportTaskToJira(taskId, 2, deps);

    expect(finishExport).toHaveBeenCalledWith(
      expect.objectContaining({ p_jira_issue_key: "PROJ-7" }),
    );
  });

  it("fails a processing row made for another Jira site without calling Jira", async () => {
    const { deps, jira, finishExport } = setup(
      {
        should_send: false,
        export: record({ jira_site_url: "https://evil.example.com" }),
      },
      { should_send: true, export: record({ id: "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c" }) },
    );
    jira.createIssue.mockResolvedValue({ id: "10043", key: "PROJ-8" });

    await exportTaskToJira(taskId, 2, deps);

    expect(jira.findIssuesByLabel).not.toHaveBeenCalled();
    expect(finishExport.mock.calls[0][0]).toMatchObject({
      p_status: "failed",
      p_error_message: "The export was started for a different Jira site or project",
      p_verified_no_issue: false,
    });
    expect(jira.createIssue).toHaveBeenCalledTimes(1);
  });

  it("fails a processing row made for another project", async () => {
    const { deps, jira, finishExport } = setup(
      { should_send: false, export: record({ jira_project_id: "99999" }) },
      { should_send: true, export: record({ id: "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c" }) },
    );
    jira.createIssue.mockResolvedValue({ id: "1", key: "PROJ-1" });

    await exportTaskToJira(taskId, 2, deps);
    expect(finishExport.mock.calls[0][0].p_status).toBe("failed");
  });

  it("asks for manual verification of an unknown export for another site", async () => {
    const { deps, jira, finishExport } = setup({
      should_send: false,
      export: record({
        status: "unknown",
        jira_site_url: "https://other.atlassian.net",
      }),
    });

    expect(await exportTaskToJira(taskId, 2, deps)).toEqual({
      kind: "manual_verification",
    });
    expect(jira.findIssuesByLabel).not.toHaveBeenCalled();
    expect(jira.createIssue).not.toHaveBeenCalled();
    expect(finishExport).not.toHaveBeenCalled();
  });

  it("stops after one repeat when the task stays reserved", async () => {
    const stale = record({ created_at: ago(settleMs + 1_000) });
    const { deps, jira, beginExport } = setup(
      { should_send: false, export: stale },
      { should_send: false, export: record({ created_at: ago(1_000) }) },
    );
    jira.findIssuesByLabel.mockResolvedValue([]);

    expect(await exportTaskToJira(taskId, 2, deps)).toEqual({
      kind: "in_progress",
    });
    expect(beginExport).toHaveBeenCalledTimes(2);
    expect(jira.createIssue).not.toHaveBeenCalled();
  });
});

describe("parseExportRecord and toPublicExport", () => {
  it("accepts a row with Postgres timestamps", () => {
    expect(
      parseExportRecord({
        ...record(),
        created_at: "2026-11-21T09:59:00.123456+00:00",
      }),
    ).not.toBeNull();
  });

  it.each([
    ["null", null],
    ["a bad status", { ...record(), status: "done" }],
    ["a bad id", { ...record(), id: "1" }],
    ["a bad date", { ...record(), created_at: "yesterday" }],
  ])("rejects %s", (_name, value) => {
    expect(parseExportRecord(value)).toBeNull();
  });

  it("links the issue on the site it was created on and hides the snapshot", () => {
    const view = toPublicExport(
      record({
        status: "succeeded",
        jira_issue_id: "10042",
        jira_issue_key: "PROJ-7",
      }),
    );

    expect(view.jira_issue_url).toBe(`${siteUrl}/browse/PROJ-7`);
    expect(view).not.toHaveProperty("task_snapshot");
    expect(view).not.toHaveProperty("jira_site_url");
  });

  it("never links to a site that is not Jira Cloud", () => {
    expect(
      toPublicExport(
        record({
          jira_issue_key: "PROJ-7",
          jira_site_url: "https://evil.example.com",
        }),
      ).jira_issue_url,
    ).toBeNull();
  });

  it("has no link without a key", () => {
    expect(toPublicExport(record()).jira_issue_url).toBeNull();
  });
});