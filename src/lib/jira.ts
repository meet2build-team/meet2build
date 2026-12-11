import { apiFetch, isMissingRoute, type ApiResult } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";

// Sending an approved task to Jira (#74) and the Jira settings of a project
// (#75). The backend endpoints have no issue yet; until they exist every
// call answers that the Jira connection is not available.

export const JIRA_NOT_AVAILABLE = "Връзката с Jira още не е налична.";

// What Jira says about a task: created (with its key and link), not created,
// or unknown when Jira did not confirm the export.
export type JiraExportState =
  | { status: "created"; issueKey: string; issueUrl: string }
  | { status: "not_created" }
  | { status: "unknown" };

type JiraFailure = { ok: false; message: string; notAvailable: boolean };

export type JiraResult<T> = { ok: true; data: T } | JiraFailure;

function failure(result: ApiResult<unknown>, messages: Map<number, string>): JiraFailure {
  if (result.ok) {
    return { ok: false, message: translateApiError(undefined), notAvailable: false };
  }
  if (isMissingRoute(result)) {
    return { ok: false, message: JIRA_NOT_AVAILABLE, notAvailable: true };
  }
  const known = messages.get(result.status);
  return {
    ok: false,
    message: known ?? translateApiError(result.error),
    notAvailable: false,
  };
}

function toState(data: unknown): JiraExportState | null {
  if (typeof data !== "object" || data === null || !("status" in data)) {
    return null;
  }
  const body = data as { status: unknown; issueKey?: unknown; issueUrl?: unknown };
  if (body.status === "created" && typeof body.issueKey === "string") {
    return {
      status: "created",
      issueKey: body.issueKey,
      issueUrl: typeof body.issueUrl === "string" ? body.issueUrl : "",
    };
  }
  if (body.status === "not_created" || body.status === "unknown") {
    return { status: body.status };
  }
  return null;
}

// Sends the approved revision of a task. Sending it again returns the issue
// that already exists, so a task never gets two Jira issues (FR-07).
export async function exportTaskToJira(
  taskId: string,
  expectedRevision: number,
): Promise<JiraResult<JiraExportState>> {
  const result = await apiFetch(`/api/tasks/${taskId}/jira-export`, {
    method: "POST",
    body: { expectedRevision },
  });

  if (!result.ok) {
    if (result.status === 502) {
      // Jira refused the export: show Jira's own reason.
      return {
        ok: false,
        message: `Jira отказа задачата: ${result.error}`,
        notAvailable: false,
      };
    }
    return failure(
      result,
      new Map<number, string>([
        [409, "Задачата не е одобрена или е променена след одобрението. Презареди страницата."],
      ]),
    );
  }

  const state = toState(result.data);
  if (state === null) {
    return {
      ok: false,
      message: "Jira върна неразбираем отговор. Провери задачата в Jira.",
      notAvailable: false,
    };
  }
  return { ok: true, data: state };
}

// Asks Jira whether an export with an unknown result created an issue.
export async function checkJiraExport(taskId: string): Promise<JiraResult<JiraExportState>> {
  const result = await apiFetch(`/api/tasks/${taskId}/jira-export/check`, { method: "POST" });
  if (!result.ok) {
    return failure(result, new Map<number, string>());
  }
  const state = toState(result.data);
  if (state === null) {
    return { ok: false, message: "Jira върна неразбираем отговор. Опитай пак.", notAvailable: false };
  }
  return { ok: true, data: state };
}

// A member sees only whether Jira is configured; an owner also sees the
// settings. The API token is never returned, only whether one is saved.
export type JiraSettings = {
  configured: boolean;
  siteUrl?: string;
  projectKey?: string;
  email?: string;
  hasToken?: boolean;
};

export type JiraSettingsInput = {
  siteUrl: string;
  projectKey: string;
  email: string;
  // Left out to keep the saved token.
  apiToken?: string;
};

export type JiraConnectionTest = {
  canBrowseProject: boolean;
  canCreateIssues: boolean;
  message?: string;
};

const OWNER_ONLY = new Map<number, string>([
  [403, "Само собственикът на проекта може да променя настройките на Jira."],
]);

export async function loadJiraSettings(projectId: string): Promise<JiraResult<JiraSettings>> {
  const result = await apiFetch<JiraSettings>(`/api/projects/${projectId}/jira-settings`);
  return result.ok ? { ok: true, data: result.data } : failure(result, new Map<number, string>());
}

export async function saveJiraSettings(
  projectId: string,
  input: JiraSettingsInput,
): Promise<JiraResult<JiraSettings>> {
  const result = await apiFetch<JiraSettings>(`/api/projects/${projectId}/jira-settings`, {
    method: "PUT",
    body: input,
  });
  return result.ok ? { ok: true, data: result.data } : failure(result, OWNER_ONLY);
}

export async function testJiraConnection(
  projectId: string,
): Promise<JiraResult<JiraConnectionTest>> {
  const result = await apiFetch<JiraConnectionTest>(
    `/api/projects/${projectId}/jira-settings/test`,
    { method: "POST" },
  );
  if (!result.ok) return failure(result, OWNER_ONLY);
  // The API explains a failed check in English, like its errors.
  const { message, ...checks } = result.data;
  return {
    ok: true,
    data: message === undefined ? checks : { ...checks, message: translateApiError(message) },
  };
}
