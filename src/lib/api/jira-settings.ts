import { exceedsLength, isEmailAddress } from "@/lib/api/request";

// Checks the body of PUT /api/projects/[projectId]/jira-settings (#75):
// { siteUrl, projectKey, email, apiToken? }. Returns the cleaned values or the
// error message for a 400. The database checks the same rules again.

export type JiraSettingsInput = {
  // Always the site origin, for example https://team.atlassian.net.
  siteUrl: string;
  // Upper case, as Jira shows project keys.
  projectKey: string;
  email: string;
  // Undefined keeps the saved token.
  apiToken?: string;
};

export type JiraSettingsCheck =
  | { ok: true; value: JiraSettingsInput }
  | { ok: false; error: string };

export const invalidSiteUrl =
  "Jira site URL must look like https://your-site.atlassian.net";
export const invalidProjectKey = "Invalid Jira project key";
export const invalidApiToken = "Invalid API token";

// Jira Cloud sites only. The server sends the saved token to this address, so
// accepting any URL would let an owner send requests to internal addresses.
const sitePattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.atlassian\.net$/;
const projectKeyPattern = /^[A-Z][A-Z0-9_]{1,254}$/;
const maxTokenLength = 1024;

// Accepts the address of any page on the site, for example a board link
// copied from the browser, and keeps only https://<site>.atlassian.net.
export function normalizeJiraSiteUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    !sitePattern.test(url.hostname)
  ) {
    return null;
  }
  return `https://${url.hostname}`;
}

export function parseJiraSettingsInput(body: Record<string, unknown>): JiraSettingsCheck {
  const siteUrl = normalizeJiraSiteUrl(body.siteUrl);
  if (siteUrl === null) return { ok: false, error: invalidSiteUrl };

  const projectKey =
    typeof body.projectKey === "string" ? body.projectKey.trim().toUpperCase() : "";
  if (!projectKeyPattern.test(projectKey)) return { ok: false, error: invalidProjectKey };

  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!isEmailAddress(email)) return { ok: false, error: "Invalid email address" };

  let apiToken: string | undefined;
  if (body.apiToken !== undefined && body.apiToken !== null) {
    if (typeof body.apiToken !== "string") return { ok: false, error: invalidApiToken };
    const token = body.apiToken.trim();
    if (token !== "") {
      if (/\s/.test(token) || exceedsLength(token, maxTokenLength)) {
        return { ok: false, error: invalidApiToken };
      }
      apiToken = token;
    }
  }

  return { ok: true, value: { siteUrl, projectKey, email, apiToken } };
}