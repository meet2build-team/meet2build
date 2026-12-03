import { afterEach, describe, expect, it, vi } from "vitest";
import {
  JIRA_NOT_AVAILABLE,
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

describe("exportTaskToJira", () => {
  it("sends the approved revision and returns the Jira issue", async () => {
    const fetchMock = stubFetch(
      Response.json(
        { status: "created", issueKey: "M2B-7", issueUrl: "https://example.atlassian.net/browse/M2B-7" },
        { status: 201 },
      ),
    );

    const result = await exportTaskToJira(taskId, 3);

    expect(result).toEqual({
      ok: true,
      data: {
        status: "created",
        issueKey: "M2B-7",
        issueUrl: "https://example.atlassian.net/browse/M2B-7",
      },
    });
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe(`/api/tasks/${taskId}/jira-export`);
    expect(JSON.parse(String(init?.body))).toEqual({ expectedRevision: 3 });
  });

  it("reports an unknown result when Jira did not confirm", async () => {
    stubFetch(Response.json({ status: "unknown" }, { status: 202 }));

    expect(await exportTaskToJira(taskId, 1)).toEqual({ ok: true, data: { status: "unknown" } });
  });

  it("explains a task that is not approved or changed", async () => {
    stubFetch(Response.json({ error: "Task proposal must be approved" }, { status: 409 }));

    const result = await exportTaskToJira(taskId, 1);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("не е одобрена");
    }
  });

  it("shows the reason Jira gave for a refusal", async () => {
    stubFetch(Response.json({ error: "You do not have permission" }, { status: 502 }));

    const result = await exportTaskToJira(taskId, 1);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.message).toContain("You do not have permission");
    }
  });

  it("says that Jira is not available while the route is missing", async () => {
    stubFetch(new Response("<html>404</html>", { status: 404 }));

    expect(await exportTaskToJira(taskId, 1)).toEqual({
      ok: false,
      message: JIRA_NOT_AVAILABLE,
      notAvailable: true,
    });
  });
});

describe("checkJiraExport", () => {
  it("returns not_created so a new export is allowed", async () => {
    stubFetch(Response.json({ status: "not_created" }));

    expect(await checkJiraExport(taskId)).toEqual({ ok: true, data: { status: "not_created" } });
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
