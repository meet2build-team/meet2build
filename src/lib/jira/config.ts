import { isEmailAddress } from "@/lib/api/request";

// What the Jira export needs to know. The connection (site, project key,
// account email and API token) is the one the project owner saved in the
// project's Jira settings; see loadJiraConnection in lib/api/jira-connection.
// Two optional server environment variables adjust how issues are made:
//
//   JIRA_ISSUE_TYPE    issue type name, "Task" by default
//   JIRA_SET_DUE_DATE  "true" to also fill Jira's Due date field
export type JiraConnectionInput = {
  siteUrl: string;
  projectKey: string;
  email: string;
  apiToken: string;
};

export type JiraOptions = {
  issueType: string;
  setDueDate: boolean;
};

export type JiraConfig = JiraConnectionInput & JiraOptions;

// Lists the names of the settings that are missing or invalid, never their
// values, so the result is safe to log.
export type JiraOptionsResult =
  | { ok: true; options: JiraOptions }
  | { ok: false; invalid: string[] };

export type JiraConfigResult =
  | { ok: true; config: JiraConfig }
  | { ok: false; invalid: string[] };

const defaultIssueType = "Task";
const maxIssueTypeLength = 60;
const maxTokenLength = 1024;

// A Jira Cloud site name is a DNS label: letters, digits and hyphens.
const siteHostPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.atlassian\.net$/;
const projectKeyPattern = /^[A-Z][A-Z0-9_]{1,254}$/;
const controlCharacters = /[\u0000-\u001F\u007F]/;

// Returns https://<site>.atlassian.net, or null when the value is anything
// else. The credentials are sent to this address, so it must be exactly a Jira
// Cloud site: https only, no user info, port, path, query or fragment. The
// saved settings are checked the same way when they are saved; this is the
// last check before a request is made.
export function normalizeJiraSiteUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    !siteHostPattern.test(url.hostname) ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }

  return `https://${url.hostname}`;
}

export function readJiraOptions(
  env: Record<string, string | undefined> = process.env,
): JiraOptionsResult {
  const issueType = (env.JIRA_ISSUE_TYPE ?? "").trim() || defaultIssueType;

  if (
    [...issueType].length > maxIssueTypeLength ||
    controlCharacters.test(issueType)
  ) {
    return { ok: false, invalid: ["JIRA_ISSUE_TYPE"] };
  }

  return {
    ok: true,
    options: { issueType, setDueDate: env.JIRA_SET_DUE_DATE === "true" },
  };
}

// Combines the saved connection with the options. A saved connection is
// already validated, so a failure here means the stored data was changed
// outside the app.
export function buildJiraConfig(
  connection: JiraConnectionInput,
  options: JiraOptions,
): JiraConfigResult {
  const invalid: string[] = [];

  const siteUrl = normalizeJiraSiteUrl(connection.siteUrl);
  if (siteUrl === null) invalid.push("siteUrl");

  if (!projectKeyPattern.test(connection.projectKey)) invalid.push("projectKey");
  if (!isEmailAddress(connection.email)) invalid.push("email");

  if (
    connection.apiToken === "" ||
    /\s/.test(connection.apiToken) ||
    [...connection.apiToken].length > maxTokenLength
  ) {
    invalid.push("apiToken");
  }

  if (invalid.length > 0 || siteUrl === null) {
    return { ok: false, invalid };
  }

  return {
    ok: true,
    config: {
      siteUrl,
      projectKey: connection.projectKey,
      email: connection.email,
      apiToken: connection.apiToken,
      ...options,
    },
  };
}