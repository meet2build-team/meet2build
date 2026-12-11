import { decryptJiraToken, readJiraTokenKey } from "@/lib/api/jira-token";
import { errorResponse, internalError } from "@/lib/api/response";
import type { createClient } from "@/lib/supabase/server";

// Server-side access to a project's saved Jira connection (#75), for the
// connection test and for the Jira export (#74, Developer 5).
//
// Usage in a route handler:
//
//   const access = await requireProjectRole(projectId, "member");
//   if (access instanceof Response) return access;
//   const connection = await loadJiraConnection(access.supabase, projectId);
//   if (connection instanceof Response) return connection;
//   await fetch(`${connection.siteUrl}/rest/api/3/issue`, {
//     method: "POST",
//     headers: { Authorization: jiraAuthorization(connection), ... },
//     ...
//   });
//
// Never send the connection, or any part of the token, to the browser.

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

export type JiraConnection = {
  siteUrl: string;
  projectKey: string;
  email: string;
  apiToken: string;
};

export type JiraConnectionTest = {
  canBrowseProject: boolean;
  canCreateIssues: boolean;
  message?: string;
};

export const jiraNotConfigured = "Jira is not configured";
export const jiraTokenUnreadable = "Saved Jira API token cannot be read. Enter it again.";
export const jiraUnreachable = "Could not reach Jira";
export const jiraRejectedCredentials = "Jira did not accept the email or API token";
export const jiraProjectNotVisible = "Jira project not found or not visible to this account";
export const jiraCannotCreateIssues = "This Jira account cannot create issues in the project";

type ConnectionRow = {
  site_url: string;
  project_key: string;
  account_email: string;
  api_token_encrypted: string;
};

// Reads the connection as the signed-in user (members only) and decrypts the
// token. Returns a 404, 422 or 500 response when it cannot.
export async function loadJiraConnection(
  supabase: SupabaseClient,
  projectId: string,
): Promise<JiraConnection | Response> {
  const { data, error } = await supabase
    .rpc("get_jira_connection", { p_project_id: projectId })
    .maybeSingle();

  if (error?.code === "PT404") return errorResponse(404, "Project not found");
  if (error) return internalError("Failed to load Jira connection", error);
  if (!data) return errorResponse(422, jiraNotConfigured);
  const row = data as ConnectionRow;

  let key: Buffer;
  try {
    key = readJiraTokenKey();
  } catch (cause) {
    return internalError("Jira token encryption key is not configured", cause);
  }

  const apiToken = decryptJiraToken(row.api_token_encrypted, projectId, key);
  // The key changed since the token was saved, or the value was altered.
  if (apiToken === null) return errorResponse(422, jiraTokenUnreadable);

  return {
    siteUrl: row.site_url,
    projectKey: row.project_key,
    email: row.account_email,
    apiToken,
  };
}

// The Authorization header for Jira Cloud: Basic with email and API token.
export function jiraAuthorization(connection: Pick<JiraConnection, "email" | "apiToken">) {
  const credentials = `${connection.email}:${connection.apiToken}`;
  return `Basic ${Buffer.from(credentials, "utf8").toString("base64")}`;
}

const timeoutMs = 10_000;

function jiraGet(connection: JiraConnection, path: string, fetchImpl: typeof fetch) {
  return fetchImpl(`${connection.siteUrl}${path}`, {
    headers: {
      Authorization: jiraAuthorization(connection),
      Accept: "application/json",
    },
    // A redirect could point away from the Atlassian site.
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
}

// Answers the two questions of the "Test connection" button: can this account
// see the project, and can it create issues in it? Returns a 502 response when
// Jira cannot be reached or does not answer normally.
export async function testJiraConnection(
  connection: JiraConnection,
  fetchImpl: typeof fetch = fetch,
): Promise<JiraConnectionTest | Response> {
  const key = encodeURIComponent(connection.projectKey);

  try {
    const project = await jiraGet(connection, `/rest/api/3/project/${key}`, fetchImpl);
    if (project.status === 401) {
      return { canBrowseProject: false, canCreateIssues: false, message: jiraRejectedCredentials };
    }
    // Jira answers 404 also when the account may not see the project.
    if (project.status === 403 || project.status === 404) {
      return { canBrowseProject: false, canCreateIssues: false, message: jiraProjectNotVisible };
    }
    if (!project.ok) return errorResponse(502, jiraUnreachable);

    const permissions = await jiraGet(
      connection,
      `/rest/api/3/mypermissions?projectKey=${key}&permissions=CREATE_ISSUES`,
      fetchImpl,
    );
    if (!permissions.ok) return errorResponse(502, jiraUnreachable);

    const body: unknown = await permissions.json().catch(() => null);
    const canCreateIssues = havePermission(body, "CREATE_ISSUES");
    return canCreateIssues
      ? { canBrowseProject: true, canCreateIssues: true }
      : { canBrowseProject: true, canCreateIssues: false, message: jiraCannotCreateIssues };
  } catch {
    // Network error, timeout or a redirect.
    return errorResponse(502, jiraUnreachable);
  }
}

// Reads { permissions: { <name>: { havePermission: boolean } } }.
function havePermission(body: unknown, name: string) {
  if (typeof body !== "object" || body === null) return false;
  const permissions = (body as { permissions?: unknown }).permissions;
  if (typeof permissions !== "object" || permissions === null) return false;
  const entry = (permissions as Record<string, unknown>)[name];
  return (
    typeof entry === "object" &&
    entry !== null &&
    (entry as { havePermission?: unknown }).havePermission === true
  );
}