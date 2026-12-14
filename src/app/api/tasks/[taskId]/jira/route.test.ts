import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST, maxDuration } from "@/app/api/tasks/[taskId]/jira/route";
import { encryptJiraToken, readJiraTokenKey } from "@/lib/api/jira-token";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const taskId = "0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";
const projectId = "51f33787-6254-4fa7-ae22-d9263d00c8ba";
const otherProjectId = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const exportId = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
const siteUrl = "https://team.atlassian.net";
const encryptionKey = Buffer.alloc(32, 7).toString("base64");

const row = {
  id: exportId,
  task_id: taskId,
  task_revision: 2,
  jira_site_url: siteUrl,
  jira_project_id: "M2B",
  task_snapshot: {
    id: taskId,
    title: "Send the report",
    description: "Include the numbers.",
    assignee: null,
    due_date: null,
    revision: 2,
    review_status: "approved",
  },
  status: "processing",
  created_at: new Date().toISOString(),
  finished_at: null,
  jira_issue_id: null,
  jira_issue_key: null,
  error_message: null,
};

type Result = { data: unknown; error: unknown };

// The saved Jira settings as get_jira_connection returns them, with the token
// encrypted by the real module for the given project.
function connectionRow(overrides: Record<string, unknown> = {}, forProject = projectId) {
  return {
    site_url: siteUrl,
    project_key: "M2B",
    account_email: "dev@example.com",
    api_token_encrypted: encryptJiraToken(
      "secret-token-123",
      forProject,
      readJiraTokenKey(encryptionKey),
    ),
    ...overrides,
  };
}

function context(id = taskId) {
  return { params: Promise.resolve({ taskId: id }) };
}

function post(body: unknown = { expected_revision: 2 }, headers: HeadersInit = {}) {
  return new Request(`http://localhost/api/tasks/${taskId}/jira`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// What supabase.rpc(...) returns: awaitable, and with maybeSingle().
function reply(result: Result) {
  return Object.assign(Promise.resolve(result), {
    maybeSingle: async () => result,
  });
}

function taskChain(result: Result) {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
  };
  return chain;
}

// Signs in a project member. The state holds what each database call returns;
// a test changes it before calling the route.
function signIn() {
  const state: { task: Result; connection: Result; begin: Result } = {
    task: {
      data: {
        analysis_runs: {
          transcript_versions: { meetings: { project_id: projectId } },
        },
      },
      error: null,
    },
    connection: { data: connectionRow(), error: null },
    begin: { data: { should_send: true, export: row }, error: null },
  };

  const rpc = vi.fn((name: string, _args?: unknown) => {
    if (name === "get_jira_connection") return reply(state.connection);
    if (name === "begin_jira_export") return reply(state.begin);
    throw new Error(`Unexpected rpc ${name}`);
  });
  // Tests make this return different query-builder fakes (taskChain here,
  // listChain for the exports query), so its return type is unknown.
  const from = vi.fn((_table: string): unknown => taskChain(state.task));

  vi.mocked(requireUser).mockResolvedValue({
    user: { id: "user-1" },
    supabase: { rpc, from },
  } as unknown as Awaited<ReturnType<typeof requireUser>>);

  return { rpc, from, state };
}

function beginCalls(rpc: ReturnType<typeof signIn>["rpc"]) {
  return rpc.mock.calls.filter(([name]) => name === "begin_jira_export");
}

function serviceClient() {
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
    data: {
      ...row,
      status: args.p_status,
      jira_issue_id: args.p_jira_issue_id,
      jira_issue_key: args.p_jira_issue_key,
      error_message: args.p_error_message,
      finished_at: new Date().toISOString(),
    },
    error: null,
  }));
  vi.mocked(createServiceClient).mockReturnValue({
    rpc,
  } as unknown as ReturnType<typeof createServiceClient>);
  return { rpc };
}

async function expectError(response: Response, status: number, message: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await response.json()).toEqual({ error: message });
}

beforeEach(() => {
  vi.stubEnv("JIRA_TOKEN_ENCRYPTION_KEY", encryptionKey);
  vi.stubEnv("JIRA_ISSUE_TYPE", "");
  vi.stubEnv("JIRA_SET_DUE_DATE", "");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.mocked(requireUser).mockReset();
  vi.mocked(createServiceClient).mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /api/tasks/[taskId]/jira", () => {
  it("returns 401 when the user is not signed in", async () => {
    vi.mocked(requireUser).mockResolvedValue(null);

    await expectError(await POST(post(), context()), 401, "Unauthorized");
  });

  it("returns 400 for an invalid task ID", async () => {
    signIn();

    await expectError(
      await POST(post(), context("not-a-uuid")),
      400,
      "Invalid task ID",
    );
  });

  it("returns 415 without a JSON content type", async () => {
    signIn();
    const request = new Request("http://localhost/api/tasks/x/jira", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{}",
    });

    expect((await POST(request, context())).status).toBe(415);
  });

  it("returns 400 for fields other than expected_revision", async () => {
    const { rpc } = signIn();

    await expectError(
      await POST(post({ expected_revision: 2, jira_site_url: "https://x" }), context()),
      400,
      "Request body must contain only expected_revision",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([undefined, 0, -1, 1.5, "2", 2_147_483_648])(
    "returns 400 for expected_revision %s",
    async (value) => {
      signIn();

      await expectError(
        await POST(post({ expected_revision: value }), context()),
        400,
        "expected_revision must be a positive integer",
      );
    },
  );

  it("returns 404 before anything else when the task is not visible", async () => {
    const { rpc, state } = signIn();
    serviceClient();
    state.task = { data: null, error: null };

    await expectError(await POST(post(), context()), 404, "Task not found");
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns 404 for a non-member of the project", async () => {
    const { rpc, state } = signIn();
    serviceClient();
    state.connection = { data: null, error: { code: "PT404", message: "x" } };

    await expectError(await POST(post(), context()), 404, "Project not found");
    expect(beginCalls(rpc)).toHaveLength(0);
  });

  it("reads the saved settings of the task's project", async () => {
    const { rpc } = signIn();
    serviceClient();
    vi.stubGlobal("fetch", vi.fn(async () => json({ id: "1", key: "M2B-1" }, 201)));

    await POST(post(), context());

    expect(rpc).toHaveBeenCalledWith("get_jira_connection", {
      p_project_id: projectId,
    });
  });

  it("returns 422 before changing anything when Jira is not set up", async () => {
    const { rpc, state } = signIn();
    serviceClient();
    state.connection = { data: null, error: null };

    await expectError(await POST(post(), context()), 422, "Jira is not configured");
    expect(beginCalls(rpc)).toHaveLength(0);
  });

  it("returns 422 when the saved token cannot be read", async () => {
    const { rpc, state } = signIn();
    serviceClient();
    // Encrypted for another project, so it must not decrypt here.
    state.connection = { data: connectionRow({}, otherProjectId), error: null };

    await expectError(
      await POST(post(), context()),
      422,
      "Saved Jira API token cannot be read. Enter it again.",
    );
    expect(beginCalls(rpc)).toHaveLength(0);
  });

  it("returns a generic 500 when the encryption key is missing", async () => {
    const { rpc } = signIn();
    serviceClient();
    vi.stubEnv("JIRA_TOKEN_ENCRYPTION_KEY", "");

    await expectError(await POST(post(), context()), 500, "Internal server error");
    expect(beginCalls(rpc)).toHaveLength(0);
  });

  it("returns 422 when the saved settings are not valid", async () => {
    const { rpc, state } = signIn();
    serviceClient();
    state.connection = {
      data: connectionRow({ site_url: "https://evil.example.com" }),
      error: null,
    };

    await expectError(await POST(post(), context()), 422, "Jira is not configured");
    expect(beginCalls(rpc)).toHaveLength(0);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "evil.example.com",
    );
  });

  it("returns 503 when the issue type setting is invalid", async () => {
    const { rpc } = signIn();
    serviceClient();
    vi.stubEnv("JIRA_ISSUE_TYPE", "x".repeat(100));

    await expectError(await POST(post(), context()), 503, "Jira export is unavailable");
    expect(beginCalls(rpc)).toHaveLength(0);
  });

  it("returns 503 before changing anything when the service key is missing", async () => {
    const { rpc } = signIn();
    vi.mocked(createServiceClient).mockImplementation(() => {
      throw new Error("Supabase service role is not configured");
    });

    await expectError(await POST(post(), context()), 503, "Jira export is unavailable");
    expect(beginCalls(rpc)).toHaveLength(0);
  });

  it("allows the request 60 seconds", () => {
    expect(maxDuration).toBe(60);
  });

  it("creates the issue in the project's Jira and returns 201", async () => {
    const { rpc } = signIn();
    const service = serviceClient();
    const fetchMock = vi.fn(async () =>
      json({ id: "10042", key: "M2B-7", self: "x" }, 201),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(post(), context());

    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      export: {
        id: exportId,
        task_id: taskId,
        task_revision: 2,
        status: "succeeded",
        jira_issue_id: "10042",
        jira_issue_key: "M2B-7",
        jira_issue_url: `${siteUrl}/browse/M2B-7`,
        error_message: null,
        created_at: row.created_at,
        finished_at: expect.any(String),
      },
    });

    // begin runs as the user, with the saved site and project key.
    expect(rpc).toHaveBeenCalledWith("begin_jira_export", {
      p_task_id: taskId,
      p_expected_revision: 2,
      p_jira_site_url: siteUrl,
      p_jira_project_id: "M2B",
    });
    // finish runs with the service-role client.
    expect(service.rpc).toHaveBeenCalledWith("finish_jira_export", {
      p_export_id: exportId,
      p_status: "succeeded",
      p_jira_issue_id: "10042",
      p_jira_issue_key: "M2B-7",
      p_error_message: null,
      p_verified_no_issue: false,
    });

    // The issue goes to the saved site, with the saved email and token.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${siteUrl}/rest/api/3/issue`);
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("dev@example.com:secret-token-123").toString("base64")}`,
    );
    const sent = JSON.parse(init.body as string);
    expect(sent.fields.project).toEqual({ key: "M2B" });
    expect(sent.fields.issuetype).toEqual({ name: "Task" });
    expect(sent.fields).not.toHaveProperty("assignee");
  });

  it("uses the issue type from the environment", async () => {
    signIn();
    serviceClient();
    vi.stubEnv("JIRA_ISSUE_TYPE", "Story");
    const fetchMock = vi.fn(async () => json({ id: "1", key: "M2B-1" }, 201));
    vi.stubGlobal("fetch", fetchMock);

    await POST(post(), context());

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).fields.issuetype).toEqual({ name: "Story" });
  });

  it("ignores the old JIRA_* credential variables", async () => {
    signIn();
    serviceClient();
    vi.stubEnv("JIRA_SITE_URL", "https://other.atlassian.net");
    vi.stubEnv("JIRA_EMAIL", "other@example.com");
    vi.stubEnv("JIRA_API_TOKEN", "other-token");
    vi.stubEnv("JIRA_PROJECT_ID", "99999");
    const fetchMock = vi.fn(async () => json({ id: "1", key: "M2B-1" }, 201));
    vi.stubGlobal("fetch", fetchMock);

    await POST(post(), context());

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(`${siteUrl}/rest/api/3/issue`);
  });

  it("marks the issue with the m2b label", async () => {
    signIn();
    serviceClient();
    const fetchMock = vi.fn(async () => json({ id: "1", key: "M2B-1" }, 201));
    vi.stubGlobal("fetch", fetchMock);

    await POST(post(), context());

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(init.body as string).fields.labels).toEqual([
      "meet2build",
      `m2b-${taskId}`,
    ]);
  });

  it("returns the existing export with 200 and does not call Jira again", async () => {
    const { state } = signIn();
    const service = serviceClient();
    state.begin = {
      data: {
        should_send: false,
        export: {
          ...row,
          status: "succeeded",
          jira_issue_id: "10042",
          jira_issue_key: "M2B-7",
          finished_at: new Date().toISOString(),
        },
      },
      error: null,
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(post(), context());

    expect(response.status).toBe(200);
    expect((await response.json()).export.jira_issue_key).toBe("M2B-7");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("returns 409 while another request is exporting the task", async () => {
    const { state } = signIn();
    serviceClient();
    state.begin = { data: { should_send: false, export: row }, error: null };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expectError(
      await POST(post(), context()),
      409,
      "Jira export is already in progress",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [{ code: "22023", message: "x" }, 400, "Invalid Jira export request"],
    [{ code: "42501", message: "x" }, 401, "Unauthorized"],
    [{ code: "PT404", message: "x" }, 404, "Task not found"],
    [
      { code: "PT409", message: "Task proposal must be approved before Jira export" },
      409,
      "Task must be approved before Jira export",
    ],
    [
      { code: "PT409", message: "Task proposal revision conflict" },
      409,
      "Task revision conflict",
    ],
    [{ code: "PT409", message: "anything else" }, 409, "Jira export conflict"],
    [{ code: "XX000", message: "boom" }, 500, "Internal server error"],
  ])("maps the database error %j to %i", async (error, status, message) => {
    const { state } = signIn();
    const service = serviceClient();
    state.begin = { data: null, error };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expectError(await POST(post(), context()), status, message);
    // Nothing reaches Jira and no export result is recorded.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("returns 502 and records a failure when Jira rejects the issue", async () => {
    signIn();
    const service = serviceClient();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ errors: { duedate: "secret-token-123 leaked" } }, 400),
      ),
    );

    await expectError(await POST(post(), context()), 502, "Jira rejected the task");
    expect(service.rpc).toHaveBeenCalledWith(
      "finish_jira_export",
      expect.objectContaining({
        p_status: "failed",
        p_error_message: "Jira rejected the issue (HTTP 400); check fields: duedate",
      }),
    );
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "secret-token-123",
    );
  });

  it("returns 502 when Jira refuses the credentials", async () => {
    signIn();
    serviceClient();
    vi.stubGlobal("fetch", vi.fn(async () => json({}, 401)));

    await expectError(
      await POST(post(), context()),
      502,
      "Jira refused the configured credentials",
    );
  });

  it("returns 200 with an unknown export after a Jira outage", async () => {
    signIn();
    const service = serviceClient();
    // The create call and the search both fail with a 503.
    const fetchMock = vi.fn(async () => json({}, 503));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(post(), context());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await response.json()).export).toMatchObject({
      status: "unknown",
      jira_issue_key: null,
      jira_issue_url: null,
      error_message: "Jira did not confirm the request (HTTP 503)",
    });
    // One create, one search, and no second create.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(service.rpc).toHaveBeenCalledWith(
      "finish_jira_export",
      expect.objectContaining({ p_status: "unknown" }),
    );
  });

  it("verifies an unknown export before it does anything else", async () => {
    const { state } = signIn();
    const service = serviceClient();
    state.begin = {
      data: {
        should_send: false,
        export: {
          ...row,
          status: "unknown",
          error_message: "Jira did not confirm the request",
        },
      },
      error: null,
    };
    const fetchMock = vi.fn(async () =>
      json({ issues: [{ id: "10042", key: "M2B-7" }] }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(post(), context());

    expect(response.status).toBe(200);
    expect((await response.json()).export).toMatchObject({
      status: "succeeded",
      jira_issue_key: "M2B-7",
    });
    // Only a search, with the m2b label, and no issue was created.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${siteUrl}/rest/api/3/search/jql`);
    expect(JSON.parse(init.body as string).jql).toBe(`labels = "m2b-${taskId}"`);
    expect(service.rpc).toHaveBeenCalledWith(
      "finish_jira_export",
      expect.objectContaining({ p_status: "succeeded" }),
    );
  });

  it("does not use an export made for another Jira project", async () => {
    const { state } = signIn();
    serviceClient();
    // The owner changed the project key after this attempt started.
    state.begin = {
      data: {
        should_send: false,
        export: { ...row, status: "unknown", jira_project_id: "OLD" },
      },
      error: null,
    };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expectError(
      await POST(post(), context()),
      409,
      "Previous Jira export needs manual verification",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 201 when a lost reply is found by its label", async () => {
    signIn();
    serviceClient();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(json({ issues: [{ id: "10042", key: "M2B-7" }] }));
    vi.stubGlobal("fetch", fetchMock);

    const response = await POST(post(), context());

    expect(response.status).toBe(201);
    expect((await response.json()).export.jira_issue_key).toBe("M2B-7");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("returns a generic 500 when the result cannot be recorded", async () => {
    signIn();
    const service = serviceClient();
    service.rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "db down" },
    } as never);
    vi.stubGlobal("fetch", vi.fn(async () => json({ id: "10042", key: "M2B-7" }, 201)));

    await expectError(await POST(post(), context()), 500, "Internal server error");
    expect(console.error).toHaveBeenCalledWith(
      "Failed to record Jira export",
      expect.anything(),
    );
  });
});

describe("GET /api/tasks/[taskId]/jira", () => {
  function selectChain(result: Result) {
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      maybeSingle: vi.fn(async () => result),
    };
    return chain;
  }

  // The query for the exports ends at limit().
  function listChain(result: Result) {
    const chain = {
      select: vi.fn(() => chain),
      eq: vi.fn(() => chain),
      order: vi.fn(() => chain),
      limit: vi.fn(async () => result),
    };
    return chain;
  }

  it("returns 401 when the user is not signed in", async () => {
    vi.mocked(requireUser).mockResolvedValue(null);

    await expectError(await GET(new Request("http://localhost"), context()), 401, "Unauthorized");
  });

  it("returns 400 for an invalid task ID", async () => {
    signIn();

    await expectError(
      await GET(new Request("http://localhost"), context("nope")),
      400,
      "Invalid task ID",
    );
  });

  it("returns 404 when the task is not visible to the user", async () => {
    const { from } = signIn();
    from.mockReturnValue(selectChain({ data: null, error: null }));

    await expectError(
      await GET(new Request("http://localhost"), context()),
      404,
      "Task not found",
    );
    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith("task_proposals");
  });

  it("returns a null export and an empty history when the task has none", async () => {
    const { from } = signIn();
    from
      .mockReturnValueOnce(selectChain({ data: { id: taskId }, error: null }))
      .mockReturnValueOnce(listChain({ data: [], error: null }));

    const response = await GET(new Request("http://localhost"), context());

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ export: null, exports: [] });
  });

  it("returns the history newest first, with the latest export on its own", async () => {
    const { from, rpc } = signIn();
    const exports = listChain({
      data: [
        {
          ...row,
          id: "6f7a8b9c-0d1e-4f2a-9b3c-4d5e6f7a8b9c",
          status: "succeeded",
          jira_issue_id: "10042",
          jira_issue_key: "M2B-7",
          finished_at: new Date().toISOString(),
        },
        {
          ...row,
          status: "failed",
          error_message: "Jira rejected the issue (HTTP 400); check fields: labels",
          finished_at: new Date().toISOString(),
        },
      ],
      error: null,
    });
    from
      .mockReturnValueOnce(selectChain({ data: { id: taskId }, error: null }))
      .mockReturnValueOnce(exports);

    const response = await GET(new Request("http://localhost"), context());
    const body = await response.json();

    expect(from).toHaveBeenLastCalledWith("jira_exports");
    expect(exports.eq).toHaveBeenCalledWith("task_id", taskId);
    expect(exports.order).toHaveBeenCalledWith("created_at", { ascending: false });
    expect(exports.limit).toHaveBeenCalledWith(20);
    expect(body.export).toMatchObject({
      status: "succeeded",
      jira_issue_key: "M2B-7",
      jira_issue_url: `${siteUrl}/browse/M2B-7`,
    });
    expect(body.exports.map((e: { status: string }) => e.status)).toEqual([
      "succeeded",
      "failed",
    ]);
    // A failed attempt keeps its reason in the history.
    expect(body.exports[1].error_message).toContain("labels");
    expect(body.export).not.toHaveProperty("task_snapshot");
    expect(body.exports[1]).not.toHaveProperty("task_snapshot");
    // Reading the history never touches the saved Jira token.
    expect(rpc).not.toHaveBeenCalled();
  });

  it("returns 500 when the exports cannot be read", async () => {
    const { from } = signIn();
    from
      .mockReturnValueOnce(selectChain({ data: { id: taskId }, error: null }))
      .mockReturnValueOnce(
        listChain({ data: null, error: { code: "XX000", message: "boom" } }),
      );

    await expectError(
      await GET(new Request("http://localhost"), context()),
      500,
      "Internal server error",
    );
    expect(console.error).toHaveBeenCalledWith(
      "Failed to load Jira exports",
      expect.anything(),
    );
  });
});