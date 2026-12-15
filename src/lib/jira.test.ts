import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkJiraExport,
  exportTaskToJira,
  loadJiraSettings,
  saveJiraSettings,
} from "@/lib/jira";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(response: Response) {
  const fetchMock = vi.fn<typeof fetch>(async () => response);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const taskId = "44444444-4444-4444-8444-444444444444";
const projectId = "55555555-5555-4555-8555-555555555555";

// The export as the backend returns it (toPublicExport).
function exportBody(fields: Record<string, unknown>) {
  return {
    export: {
      id: "66666666-6666-4666-8666-666666666666",
      task_id: taskId,
      task_revision: 3,
      status: "processing",
      jira_issue_id: null,
      jira_issue_key: null,
      jira_issue_url: null,
      error_message: null,
      created_at: "2026-12-15T10:00:00Z",
      finished_at: null,
      ...fields,
    },
  };
}

const succeeded = exportBody({
  status: "succeeded",
  jira_issue_id: "10042",
  jira_issue_key: "M2B-7",
  jira_issue_url: "https://example.atlassian.net/browse/M2B-7",
});

const created = {
  ok: true,
  data: {
    status: "created",
    issueKey: "M2B-7",
    issueUrl: "https://example.atlassian.net/browse/M2B-7",
  },
};

describe("exportTaskToJira", () => {
  it("posts expected_revision to the export endpoint and returns the Jira issue", async () => {
    const fetchMock = stubFetch(Response.json(succeeded, { status: 201 }));

    expect(await exportTaskToJira(taskId, 3)).toEqual(created);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe(`/api/tasks/${taskId}/jira`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ expected_revision: 3 });
  });

  it("returns the existing issue when the task was already exported", async () => {
    stubFetch(Response.json(succeeded, { status: 200 }));

    expect(await exportTaskToJira(taskId, 3)).toEqual(created);
  });

  it("reports an unknown result when Jira did not confirm", async () => {
    stubFetch(Response.json(exportBody({ status: "unknown", error_message: "x" })));

    expect(await exportTaskToJira(taskId, 1)).toEqual({ ok: true, data: { status: "unknown" } });
  });

  it("treats an export already in progress as processing", async () => {
    stubFetch(Response.json({ error: "Jira export is already in progress" }, { status: 409 }));

    expect(await exportTaskToJira(taskId, 1)).toEqual({ ok: true, data: { status: "processing" } });
  });

  it.each([
    ["Task must be approved before Jira export", 409, "Само одобрена задача"],
    ["Task revision conflict", 409, "променена"],
    ["Previous Jira export needs manual verification", 409, "ръчно"],
    ["Jira rejected the task", 502, "Jira отказа задачата"],
    ["Jira refused the configured credentials", 502, "API токен"],
    ["Jira is not configured", 422, "не е настроена"],
  ])("explains %s in Bulgarian", async (error, status, text) => {
    stubFetch(Response.json({ error }, { status }));

    const result = await exportTaskToJira(taskId, 1);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain(text);
    }
  });
});

describe("checkJiraExport", () => {
  it("posts to the check endpoint without a body and returns a found issue", async () => {
    const fetchMock = stubFetch(Response.json(succeeded));

    expect(await checkJiraExport(taskId)).toEqual(created);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe(`/api/tasks/${taskId}/jira/check`);
    expect(init?.method).toBe("POST");
    expect(init?.body).toBeUndefined();
  });

  it.each([
    ["no export", { export: null }],
    ["a failed export", exportBody({ status: "failed", finished_at: "x", error_message: "x" })],
  ])("returns not_created for %s, so the task may be sent", async (_case, body) => {
    stubFetch(Response.json(body));

    expect(await checkJiraExport(taskId)).toEqual({ ok: true, data: { status: "not_created" } });
  });

  it.each(["unknown", "processing"])("keeps a %s export blocked", async (status) => {
    stubFetch(Response.json(exportBody({ status })));

    expect(await checkJiraExport(taskId)).toEqual({ ok: true, data: { status } });
  });
});

describe("Jira settings", () => {
  it("reads the settings of a project", async () => {
    stubFetch(Response.json({ configured: false }));

    expect(await loadJiraSettings(projectId)).toEqual({ ok: true, data: { configured: false } });
  });

  it("explains that only an owner can save the settings", async () => {
    stubFetch(Response.json({ error: "Project owner role required" }, { status: 403 }));

    const result = await saveJiraSettings(projectId, {
      siteUrl: "https://example.atlassian.net",
      projectKey: "M2B",
      email: "owner@example.com",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("Само собственикът");
    }
  });
});
