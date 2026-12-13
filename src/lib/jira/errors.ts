// What a failed Jira request means for the export.
//
// "rejected": Jira answered that it did not process the request (a 400,
// 401, 403, 404 or 429, for example), so no issue was created.
// "ambiguous": a timeout, a network error, a 5xx status or an unreadable
// reply. Jira may or may not have created the issue, so the caller must
// verify before it creates another one.
export type RejectedReason = "invalid" | "unauthorized" | "rate_limited";

export type JiraFailureDetails =
  | {
      outcome: "rejected";
      reason: RejectedReason;
      status: number;
      fields?: string[];
    }
  | { outcome: "ambiguous"; status?: number };

function describe(details: JiraFailureDetails): string {
  if (details.outcome === "ambiguous") {
    return details.status === undefined
      ? "Jira did not confirm the request"
      : `Jira did not confirm the request (HTTP ${details.status})`;
  }

  switch (details.reason) {
    case "unauthorized":
      return `Jira refused the configured credentials or permissions (HTTP ${details.status})`;
    case "rate_limited":
      return "Jira was still rate limiting requests after retries (HTTP 429)";
    case "invalid": {
      const fields = details.fields ?? [];
      return fields.length === 0
        ? `Jira rejected the issue (HTTP ${details.status})`
        : `Jira rejected the issue (HTTP ${details.status}); check fields: ${fields.join(", ")}`;
    }
  }
}

// The message is built only from fixed text, the status code and Jira field
// names, never from the response body, so it is safe to store and to log.
export class JiraRequestError extends Error {
  readonly outcome: "rejected" | "ambiguous";
  readonly reason: RejectedReason | null;
  readonly status: number | null;
  readonly fields: string[];

  constructor(details: JiraFailureDetails) {
    super(describe(details));
    this.name = "JiraRequestError";
    this.outcome = details.outcome;
    this.reason = details.outcome === "rejected" ? details.reason : null;
    this.status = details.status ?? null;
    this.fields = details.outcome === "rejected" ? (details.fields ?? []) : [];
  }
}

const fieldNamePattern = /^[A-Za-z][A-Za-z0-9_.-]{0,39}$/;
const maxFieldNames = 5;

// Jira's 400 replies name the fields it rejected in an "errors" object. The
// field names help to fix the configuration; the messages are ignored.
export function extractFieldNames(body: unknown): string[] {
  if (typeof body !== "object" || body === null) return [];

  const errors = (body as { errors?: unknown }).errors;
  if (typeof errors !== "object" || errors === null || Array.isArray(errors)) {
    return [];
  }

  return Object.keys(errors)
    .filter((name) => fieldNamePattern.test(name))
    .slice(0, maxFieldNames);
}