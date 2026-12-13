import { setTimeout as wait } from "node:timers/promises";
import { normalizeJiraSiteUrl, type JiraConfig } from "@/lib/jira/config";
import { extractFieldNames, JiraRequestError } from "@/lib/jira/errors";
import type { JiraIssuePayload } from "@/lib/jira/payload";

// One attempt waits up to 10 seconds for Jira's answer. Creating an issue may
// also wait for Retry-After and retry a 429, within createDeadlineMs; a search
// is a single quick check and gets less time. Together with the checks in
// export-service.ts, a whole request stays well under the route's maxDuration.
const attemptTimeoutMs = 10_000;
const createDeadlineMs = 25_000;
const searchDeadlineMs = 10_000;
const maxRateLimitRetries = 2;

export type JiraIssueRef = { id: string; key: string };

export type JiraClient = {
  // Creates an issue. Throws a JiraRequestError: "rejected" when Jira said it
  // did not process the request, "ambiguous" when the outcome is not known.
  createIssue(payload: JiraIssuePayload): Promise<JiraIssueRef>;
  // Finds the issues that carry a label, oldest first.
  findIssuesByLabel(label: string): Promise<JiraIssueRef[]>;
};

export type JiraClientOptions = {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<unknown>;
  now?: () => number;
  createDeadlineMs?: number;
  searchDeadlineMs?: number;
};

const issueIdPattern = /^\d{1,20}$/;
const issueKeyPattern = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const labelPattern = /^[a-z0-9-]+$/;

function parseIssueRef(value: unknown): JiraIssueRef | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, key } = value as Record<string, unknown>;

  return typeof id === "string" &&
    issueIdPattern.test(id) &&
    typeof key === "string" &&
    issueKeyPattern.test(key)
    ? { id, key }
    : null;
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function discardBody(response: Response) {
  try {
    await response.arrayBuffer();
  } catch {
    // The body is not needed.
  }
}

// Waits for the time Jira asks for in Retry-After, at least one second more
// per attempt.
function retryDelayMs(response: Response, attempt: number, now: number) {
  const fallback = (attempt + 1) * 1_000;
  const retryAfter = response.headers.get("retry-after")?.trim();

  if (!retryAfter) return fallback;

  const requested = /^\d+$/.test(retryAfter)
    ? Number(retryAfter) * 1_000
    : Date.parse(retryAfter) - now;

  return Number.isNaN(requested) ? fallback : Math.max(fallback, requested);
}

// A small Jira Cloud REST client. It sends the credentials only to the
// validated https://<site>.atlassian.net address, never follows redirects,
// and builds every error message from fixed text, so nothing from Jira's
// replies or from the credentials can leak into logs or the database.
//
// It retries only a 429, the one answer that proves Jira did not process the
// request, and waits for Retry-After. It never retries a timeout, a network
// error or a 5xx, because the issue may already exist; the caller verifies
// that case by searching for the task's label.
export function createJiraClient(
  settings: Pick<JiraConfig, "siteUrl" | "email" | "apiToken">,
  options: JiraClientOptions = {},
): JiraClient {
  const siteUrl = normalizeJiraSiteUrl(settings.siteUrl);
  if (siteUrl === null) throw new Error("Invalid Jira site URL");

  const authorization = `Basic ${Buffer.from(
    `${settings.email}:${settings.apiToken}`,
  ).toString("base64")}`;
  const sleep = options.sleep ?? ((ms: number) => wait(ms));
  const now = options.now ?? Date.now;

  async function post(
    path: string,
    body: unknown,
    deadlineMs: number,
  ): Promise<Response> {
    const startedAt = now();

    for (let attempt = 0; ; attempt++) {
      const remaining = deadlineMs - (now() - startedAt);
      let response: Response;

      try {
        response = await (options.fetch ?? fetch)(`${siteUrl}${path}`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            Authorization: authorization,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          cache: "no-store",
          redirect: "error",
          signal: AbortSignal.timeout(
            Math.max(1, Math.min(attemptTimeoutMs, remaining)),
          ),
        });
      } catch {
        throw new JiraRequestError({ outcome: "ambiguous" });
      }

      if (response.ok) return response;

      const status = response.status;

      if (status === 429) {
        const delay = retryDelayMs(response, attempt, now());
        await discardBody(response);

        if (
          attempt >= maxRateLimitRetries ||
          delay >= deadlineMs - (now() - startedAt)
        ) {
          throw new JiraRequestError({
            outcome: "rejected",
            reason: "rate_limited",
            status,
          });
        }

        await sleep(delay);
        continue;
      }

      if (status === 401 || status === 403) {
        await discardBody(response);
        throw new JiraRequestError({
          outcome: "rejected",
          reason: "unauthorized",
          status,
        });
      }

      if (status < 400 || status === 408 || status >= 500) {
        await discardBody(response);
        throw new JiraRequestError({ outcome: "ambiguous", status });
      }

      const fields =
        status === 400 ? extractFieldNames(await readJson(response)) : [];
      if (status !== 400) await discardBody(response);

      throw new JiraRequestError({
        outcome: "rejected",
        reason: "invalid",
        status,
        fields,
      });
    }
  }

  return {
    async createIssue(payload) {
      const response = await post(
        "/rest/api/3/issue",
        payload,
        options.createDeadlineMs ?? createDeadlineMs,
      );
      const issue = parseIssueRef(await readJson(response));

      // Jira answered 2xx but the reply is unusable: the issue may exist.
      if (!issue) {
        throw new JiraRequestError({
          outcome: "ambiguous",
          status: response.status,
        });
      }
      return issue;
    },

    async findIssuesByLabel(label) {
      if (!labelPattern.test(label)) throw new Error("Invalid Jira label");

      const response = await post(
        "/rest/api/3/search/jql",
        {
          jql: `labels = "${label}"`,
          fields: ["summary"],
          maxResults: 10,
        },
        options.searchDeadlineMs ?? searchDeadlineMs,
      );
      const data = await readJson(response);
      const results =
        typeof data === "object" && data !== null
          ? (data as { issues?: unknown }).issues
          : undefined;

      if (!Array.isArray(results)) {
        throw new JiraRequestError({
          outcome: "ambiguous",
          status: response.status,
        });
      }

      const issues: JiraIssueRef[] = [];
      for (const result of results) {
        const issue = parseIssueRef(result);
        if (!issue) {
          throw new JiraRequestError({
            outcome: "ambiguous",
            status: response.status,
          });
        }
        issues.push(issue);
      }

      return issues.sort(
        (a, b) =>
          a.id.length - b.id.length || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
    },
  };
}