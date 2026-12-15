import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/tasks/[taskId]/jira/check/route";
import { encryptJiraToken, readJiraTokenKey } from "@/lib/api/jira-token";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";

vi.mock("@/lib/auth", () => ({ requireUser: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
// The pause between two Jira searches.
vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));

const taskId = "0b9c2b0e-4f1a-4c3e-9d2a-7f6e5d4c3b2a";
const projectId = "51f33787-6254-4fa7-ae22-d9263d00c8ba";
const siteUrl = "https://team.atlassian.net";
const encryptionKey = Buffer.alloc(32, 7).toString("base64");

const unknownRow = {
  id: "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b",
  task_id: taskId,
  task_revision: 2,
  jira_site_url: siteUrl,
  jira_project_id: "M2B",
  status: "unknown",
  created_at: new Date().toISOString(),
  finished_at: new Date().toISOString(),
  jira_issue_id: null,
  jira_issue_key: null,
  jira_issue_url: null,
  error_message: "Jira did not confirm the request",
};

type Result = { data: unknown; error: unknown };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function chain(result: Result) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    order: vi.fn(() => query),
    limit: vi.fn(() => query),
    maybeSingle: vi.fn(async () => result),
  };
  return query;
}

// Signs in a project member whose task has the given latest export.
function signIn(latest: unknown) {
  const task = {
    data: { analysis_runs: { transcript_versions: { meetings: { project_id: projectId } } } },
    error: null,
  };
  const connection = {
    site_url: siteUrl,
    project_key: "M2B",
    account_email: "dev@example.com",
    api_token_encrypted: encryptJiraToken(
      "secret-token-123",
      projectId,
      readJiraTokenKey(encryptionKey),
    ),
  };

  const rpc = vi.fn(async (name: string) => {
    if (name === "get_jira_connection") return { data: connection, error: null };
    throw new Error(`Unexpected rpc ${name}`);
  });
  const from = vi.fn((table: string) =>
    chain(table === "jira_exports" ? { data: latest, error: null } : task),
  );

  vi.mocked(requireUser).mockResolvedValue({
    user: { id: "user-1" },
    supabase: {
      rpc: (name: string) => Object.assign(rpc(name), { maybeSingle: () => rpc(name) }),
      from,
    },
  } as unknown as Awaited<ReturnType<typeof requireUser>>);
  return { rpc };
}

function serviceClient() {
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
    data: {
      ...unknownRow,
      status: args.p_status,
      jira_issue_id: args.p_jira_issue_id,
      jira_issue_key: args.p_jira_issue_key,
      error_message: args.p_error_message,
    },
    error: null,
  }));
  vi.mocked(createServiceClient).mockReturnValue({
    rpc,
  } as unknown as ReturnType<typeof createServiceClient>);
  return { rpc };
}

function stubJira(...replies: Response[]) {
  const fetchMock = vi.fn<typeof fetch>(async () => replies.shift() ?? json({ issues: [] }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// Calls to Jira that would create an issue.
function createCalls(fetchMock: ReturnType<typeof stubJira>) {
  return fetchMock.mock.calls.filter(([url]) =>
    String(url).endsWith("/rest/api/3/issue"),
  );
}

function check(id = taskId) {
  return POST(new Request(`http://localhost/api/tasks/${id}/jira/check`, { method: "POST" }), {
    params: Promise.resolve({ taskId: id }),
  });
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

describe("POST /api/tasks/[taskId]/jira/check", () => {
  it("returns 401 when the user is not signed in", async () => {
    vi.mocked(requireUser).mockResolvedValue(null);
    expect((await check()).status).toBe(401);
  });

  it("returns 400 for an invalid task ID", async () => {
    signIn(null);
    expect((await check("abc")).status).toBe(400);
  });

  it("returns a null export for a task that was never sent, without calling Jira", async () => {
    signIn(null);
    const service = serviceClient();
    const fetchMock = stubJira();

    const response = await check();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ export: null });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("returns a failed export as it is, so the task may be sent again", async () => {
    signIn({ ...unknownRow, status: "failed", error_message: "Jira rejected the task" });
    const fetchMock = stubJira();

    const response = await check();

    expect((await response.json()).export.status).toBe("failed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("records an unknown export as succeeded when Jira has the issue, without creating one", async () => {
    const { rpc } = signIn(unknownRow);
    const service = serviceClient();
    const fetchMock = stubJira(json({ issues: [{ id: "10042", key: "M2B-7" }] }));

    const response = await check();

    expect(response.status).toBe(200);
    expect((await response.json()).export).toMatchObject({
      status: "succeeded",
      jira_issue_key: "M2B-7",
      jira_issue_url: `${siteUrl}/browse/M2B-7`,
    });
    expect(createCalls(fetchMock)).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalledWith("begin_jira_export");
    expect(service.rpc).toHaveBeenCalledWith(
      "finish_jira_export",
      expect.objectContaining({ p_status: "succeeded", p_jira_issue_key: "M2B-7" }),
    );
  });

  it("keeps an unknown export unknown when Jira finds nothing, and records nothing", async () => {
    signIn(unknownRow);
    const service = serviceClient();
    const fetchMock = stubJira(json({ issues: [] }), json({ issues: [] }));

    const response = await check();

    expect(response.status).toBe(200);
    expect((await response.json()).export.status).toBe("unknown");
    // Searched twice; an empty search is no proof that no issue exists.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(createCalls(fetchMock)).toHaveLength(0);
    expect(service.rpc).not.toHaveBeenCalled();
  });

  it("returns a recent processing export as it is, without calling Jira", async () => {
    signIn({
      ...unknownRow,
      status: "processing",
      finished_at: null,
      error_message: null,
    });
    serviceClient();
    const fetchMock = stubJira();

    const response = await check();

    expect((await response.json()).export.status).toBe("processing");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns 409 for an export made for another Jira project", async () => {
    signIn({ ...unknownRow, jira_project_id: "OTHER" });
    serviceClient();
    const fetchMock = stubJira();

    const response = await check();

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Previous Jira export needs manual verification",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
