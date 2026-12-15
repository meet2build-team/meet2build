import { apiFetch, isMissingRoute, type ApiResult } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";

// Sending an approved task to Jira (#74): POST /api/tasks/{taskId}/jira and
// POST /api/tasks/{taskId}/jira/check. The Jira settings of a project (#75):
// /api/projects/{projectId}/jira-settings.

export const JIRA_NOT_AVAILABLE = "Връзката с Jira още не е налична.";

// What is known about a task in Jira:
// - created: the issue exists, with its key and link;
// - processing: an export is still running;
// - unknown: Jira did not confirm whether the issue was created. Only
//   "Провери" resolves it, so a task never gets two issues;
// - not_created: there is no issue and the task may be sent.
export type JiraExportState =
  | { status: "created"; issueKey: string; issueUrl: string }
  | { status: "processing" }
  | { status: "unknown" }
  | { status: "not_created" };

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

// Reads the { export } that both endpoints return. A null export (the task
// was never sent) or a failed one means that no issue exists.
function toState(data: unknown): JiraExportState | null {
  if (typeof data !== "object" || data === null || !("export" in data)) {
    return null;
  }
  const row = (data as { export: unknown }).export;
  if (row === null) {
    return { status: "not_created" };
  }
  if (typeof row !== "object") {
    return null;
  }

  const { status, jira_issue_key: issueKey, jira_issue_url: issueUrl } = row as Record<
    string,
    unknown
  >;
  if (status === "succeeded" && typeof issueKey === "string") {
    return { status: "created", issueKey, issueUrl: typeof issueUrl === "string" ? issueUrl : "" };
  }
  if (status === "processing" || status === "unknown") {
    return { status };
  }
  if (status === "failed") {
    return { status: "not_created" };
  }
  return null;
}

function exportFailure(message: string): JiraFailure {
  return { ok: false, message, notAvailable: false };
}

function readState(data: unknown): JiraResult<JiraExportState> {
  const state = toState(data);
  return state === null
    ? exportFailure("Сървърът върна неразбираем отговор. Провери задачата в Jira.")
    : { ok: true, data: state };
}

// Sends the approved revision of a task. Sending it again returns the issue
// that already exists, so a task never gets two Jira issues (FR-07).
export async function exportTaskToJira(
  taskId: string,
  expectedRevision: number,
): Promise<JiraResult<JiraExportState>> {
  const result = await apiFetch(`/api/tasks/${taskId}/jira`, {
    method: "POST",
    body: { expected_revision: expectedRevision },
  });

  if (!result.ok) {
    // Another request is sending the task right now; "Провери" follows it.
    if (result.status === 409 && result.error === "Jira export is already in progress") {
      return { ok: true, data: { status: "processing" } };
    }
    return exportFailure(translateApiError(result.error));
  }
  return readState(result.data);
}

// Checks an export that is processing or unknown in Jira. It never sends
// the task and never creates an issue.
export async function checkJiraExport(taskId: string): Promise<JiraResult<JiraExportState>> {
  const result = await apiFetch(`/api/tasks/${taskId}/jira/check`, { method: "POST" });
  return result.ok ? readState(result.data) : exportFailure(translateApiError(result.error));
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
