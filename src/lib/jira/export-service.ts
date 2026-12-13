import { setTimeout as wait } from "node:timers/promises";
import { isUuid } from "@/lib/api/request";
import type { JiraClient, JiraIssueRef } from "@/lib/jira/client";
import { normalizeJiraSiteUrl, type JiraConfig } from "@/lib/jira/config";
import { JiraRequestError, type RejectedReason } from "@/lib/jira/errors";
import {
  buildIssuePayload,
  parseTaskSnapshot,
  taskLabel,
} from "@/lib/jira/payload";

// A processing export older than this was abandoned (its request died) and is
// treated as unknown. It is much longer than a whole request, which the
// route limits to 60 seconds.
export const settleMs = 120_000;

// Jira's search index can lag behind a new issue, so when a search finds
// nothing it is repeated once after this pause before the earlier attempt is
// declared failed.
export const recheckDelayMs = 3_000;

export type RpcError = { code?: string; message?: string };
type RpcResult = PromiseLike<{ data: unknown; error: RpcError | null }>;

// The jira_exports table stores the Jira project key in jira_project_id.
export type BeginArgs = {
  p_task_id: string;
  p_expected_revision: number;
  p_jira_site_url: string;
  p_jira_project_id: string;
};

export type FinishArgs = {
  p_export_id: string;
  p_status: "succeeded" | "failed" | "unknown";
  p_jira_issue_id: string | null;
  p_jira_issue_key: string | null;
  p_error_message: string | null;
  p_verified_no_issue: boolean;
};

export type ExportDeps = {
  config: Pick<
    JiraConfig,
    "siteUrl" | "projectKey" | "issueType" | "setDueDate"
  >;
  jira: JiraClient;
  // begin_jira_export, called as the signed-in user.
  beginExport: (args: BeginArgs) => RpcResult;
  // finish_jira_export, called with the service-role key.
  finishExport: (args: FinishArgs) => RpcResult;
  now?: () => number;
  sleep?: (ms: number) => Promise<unknown>;
};

// A row of the jira_exports table.
export type ExportRecord = {
  id: string;
  task_id: string;
  task_revision: number;
  jira_site_url: string;
  jira_project_id: string;
  task_snapshot: unknown;
  status: "processing" | "succeeded" | "failed" | "unknown";
  created_at: string;
  finished_at: string | null;
  jira_issue_id: string | null;
  jira_issue_key: string | null;
  error_message: string | null;
};

export type ExportOutcome =
  | { kind: "exported"; created: boolean; export: ExportRecord }
  | { kind: "in_progress" }
  // An earlier attempt belongs to another Jira site or project than the
  // current configuration, so it cannot be verified here.
  | { kind: "manual_verification" }
  // Jira said it did not process the request; no issue was created.
  | { kind: "rejected"; reason: RejectedReason; export: ExportRecord }
  // Jira may have created the issue and a search did not confirm it. This is
  // a result the user sees, not an error; the next attempt verifies it first.
  | { kind: "unknown"; export: ExportRecord }
  | { kind: "database_error"; stage: "begin" | "finish"; error: RpcError }
  | { kind: "invalid_response" };

const statuses = new Set(["processing", "succeeded", "failed", "unknown"]);

function stringOrNull(value: unknown) {
  return typeof value === "string" ? value : null;
}

export function parseExportRecord(value: unknown): ExportRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;

  if (
    !isUuid(row.id) ||
    !isUuid(row.task_id) ||
    typeof row.status !== "string" ||
    !statuses.has(row.status) ||
    typeof row.task_revision !== "number" ||
    !Number.isInteger(row.task_revision) ||
    typeof row.jira_site_url !== "string" ||
    typeof row.jira_project_id !== "string" ||
    typeof row.created_at !== "string" ||
    Number.isNaN(Date.parse(row.created_at))
  ) {
    return null;
  }

  return {
    id: row.id,
    task_id: row.task_id,
    task_revision: row.task_revision,
    jira_site_url: row.jira_site_url,
    jira_project_id: row.jira_project_id,
    task_snapshot: row.task_snapshot,
    status: row.status as ExportRecord["status"],
    created_at: row.created_at,
    finished_at: stringOrNull(row.finished_at),
    jira_issue_id: stringOrNull(row.jira_issue_id),
    jira_issue_key: stringOrNull(row.jira_issue_key),
    error_message: stringOrNull(row.error_message),
  };
}

// The export as the API returns it. The task snapshot and the stored site
// URL stay out. The issue link uses the site the issue was created on, so it
// keeps working after the project's Jira settings change. Only a succeeded
// export has a key, and only this server records a success, always for the
// project's saved site; the site is still checked before it goes in a link.
export function toPublicExport(record: ExportRecord) {
  const siteUrl = normalizeJiraSiteUrl(record.jira_site_url);

  return {
    id: record.id,
    task_id: record.task_id,
    task_revision: record.task_revision,
    status: record.status,
    jira_issue_id: record.jira_issue_id,
    jira_issue_key: record.jira_issue_key,
    jira_issue_url:
      siteUrl !== null && record.jira_issue_key !== null
        ? `${siteUrl}/browse/${encodeURIComponent(record.jira_issue_key)}`
        : null,
    error_message: record.error_message,
    created_at: record.created_at,
    finished_at: record.finished_at,
  };
}

// Logs what failed without anything from Jira's replies or the credentials.
function logFailure(stage: string, error: unknown) {
  console.error(
    "Jira export failed",
    error instanceof JiraRequestError
      ? {
          stage,
          outcome: error.outcome,
          reason: error.reason,
          status: error.status,
          fields: error.fields,
        }
      : { stage, name: error instanceof Error ? error.name : "unknown" },
  );
}

type Finished = { record: ExportRecord } | { error: RpcError };

// Records the result of an export. A failed call is tried once more; the
// database function accepts the same result twice. A rejection by the
// database itself is final.
async function finish(deps: ExportDeps, args: FinishArgs): Promise<Finished> {
  let error: RpcError = { message: "Unexpected response" };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const result = await deps.finishExport(args);

      if (!result.error) {
        const record = parseExportRecord(result.data);
        if (record) return { record };
        error = { message: "Unexpected response" };
        continue;
      }

      error = result.error;
      if (["22023", "PT404", "PT409"].includes(error.code ?? "")) break;
    } catch {
      error = { message: "Request failed" };
    }
  }

  return { error };
}

function finishArgs(
  exportId: string,
  status: FinishArgs["p_status"],
  details: {
    issue?: JiraIssueRef;
    message?: string;
    verifiedNoIssue?: boolean;
  } = {},
): FinishArgs {
  return {
    p_export_id: exportId,
    p_status: status,
    p_jira_issue_id: details.issue?.id ?? null,
    p_jira_issue_key: details.issue?.key ?? null,
    p_error_message: details.message ?? null,
    p_verified_no_issue: details.verifiedNoIssue ?? false,
  };
}

async function recordSuccess(
  record: ExportRecord,
  issue: JiraIssueRef,
  created: boolean,
  deps: ExportDeps,
): Promise<ExportOutcome> {
  const done = await finish(deps, finishArgs(record.id, "succeeded", { issue }));

  if ("error" in done) {
    // The issue exists but the export is still processing. Its ID and key are
    // logged, and a later attempt finds the issue again by its label.
    console.error("Jira issue created but the export was not recorded", {
      exportId: record.id,
      issueKey: issue.key,
    });
    return { kind: "database_error", stage: "finish", error: done.error };
  }

  return { kind: "exported", created, export: done.record };
}

// Sends a new export to Jira. Only a rejection by Jira is recorded as
// failed; anything else is verified by searching for the task's label, and
// stays unknown when that does not find the issue. It never creates a
// second issue by itself.
async function sendExport(
  record: ExportRecord,
  deps: ExportDeps,
): Promise<ExportOutcome> {
  const task = parseTaskSnapshot(record.task_snapshot);

  if (!task) {
    const done = await finish(
      deps,
      finishArgs(record.id, "failed", {
        message: "The task data could not be read for export",
      }),
    );
    return "error" in done
      ? { kind: "database_error", stage: "finish", error: done.error }
      : { kind: "rejected", reason: "invalid", export: done.record };
  }

  const payload = buildIssuePayload(task, deps.config);

  let issue: JiraIssueRef;
  try {
    issue = await deps.jira.createIssue(payload);
  } catch (error) {
    logFailure("create", error);

    if (error instanceof JiraRequestError && error.outcome === "rejected") {
      const done = await finish(
        deps,
        finishArgs(record.id, "failed", { message: error.message }),
      );
      return "error" in done
        ? { kind: "database_error", stage: "finish", error: done.error }
        : {
            kind: "rejected",
            reason: error.reason ?? "invalid",
            export: done.record,
          };
    }

    // The outcome is not known: look for the issue before giving up.
    let found: JiraIssueRef[] = [];
    try {
      found = await deps.jira.findIssuesByLabel(taskLabel(task.id));
    } catch (searchError) {
      logFailure("verify", searchError);
    }

    if (found.length > 0) return recordSuccess(record, found[0], true, deps);

    const done = await finish(
      deps,
      finishArgs(record.id, "unknown", {
        message:
          error instanceof JiraRequestError
            ? error.message
            : "Jira did not confirm the request",
      }),
    );
    return "error" in done
      ? { kind: "database_error", stage: "finish", error: done.error }
      : { kind: "unknown", export: done.record };
  }

  return recordSuccess(record, issue, true, deps);
}

// Checks what happened to an export whose result is unknown. It looks for
// the task's label in Jira. If nothing is found it looks once more after a
// few seconds, because the search index can lag. Only when both searches find
// nothing is the earlier attempt recorded as failed, which allows a new one.
// A search that cannot be completed leaves the export unknown.
async function verifyUnknown(
  record: ExportRecord,
  deps: ExportDeps,
): Promise<ExportOutcome | { kind: "retry" }> {
  const sleep = deps.sleep ?? ((ms: number) => wait(ms));
  const label = taskLabel(record.task_id);

  let found: JiraIssueRef[];
  try {
    found = await deps.jira.findIssuesByLabel(label);
    if (found.length === 0) {
      await sleep(recheckDelayMs);
      found = await deps.jira.findIssuesByLabel(label);
    }
  } catch (error) {
    logFailure("verify", error);
    return { kind: "unknown", export: record };
  }

  if (found.length > 0) return recordSuccess(record, found[0], false, deps);

  const done = await finish(
    deps,
    finishArgs(record.id, "failed", {
      message: "Verified in Jira that the previous attempt created no issue",
      verifiedNoIssue: true,
    }),
  );
  return "error" in done
    ? { kind: "database_error", stage: "finish", error: done.error }
    : { kind: "retry" };
}

// Handles an export that begin_jira_export returned instead of a new one.
async function resolveExisting(
  record: ExportRecord,
  deps: ExportDeps,
  nowMs: number,
): Promise<ExportOutcome | { kind: "retry" }> {
  if (record.status === "succeeded") {
    return { kind: "exported", created: false, export: record };
  }
  if (record.status === "failed") return { kind: "invalid_response" };

  // begin_jira_export accepts any site and project from any member, so the
  // stored values are never used to reach Jira. A row that does not match
  // the configuration was not made by this app.
  const mismatched =
    record.jira_site_url !== deps.config.siteUrl ||
    record.jira_project_id !== deps.config.projectKey;
  const ageMs = nowMs - Date.parse(record.created_at);

  if (record.status === "processing") {
    if (mismatched) {
      const done = await finish(
        deps,
        finishArgs(record.id, "failed", {
          message: "The export was started for a different Jira site or project",
        }),
      );
      return "error" in done
        ? { kind: "database_error", stage: "finish", error: done.error }
        : { kind: "retry" };
    }

    if (ageMs < settleMs) return { kind: "in_progress" };

    // The request that started it died before it recorded a result.
    const marked = await finish(
      deps,
      finishArgs(record.id, "unknown", {
        message: "The export did not finish and its result is not known",
      }),
    );
    if ("error" in marked) {
      return { kind: "database_error", stage: "finish", error: marked.error };
    }
    return verifyUnknown(marked.record, deps);
  }

  if (mismatched) return { kind: "manual_verification" };
  return verifyUnknown(record, deps);
}

// Exports an approved task to Jira at most once.
//
// begin_jira_export checks that the user is a project member, that the
// revision is the one the user approved and that the task is approved. It
// locks the task against edits and allows one active export per task, so a
// second request gets the existing export back instead of a new one. This
// function then sends the issue, or verifies an earlier attempt first.
export async function exportTaskToJira(
  taskId: string,
  expectedRevision: number,
  deps: ExportDeps,
): Promise<ExportOutcome> {
  const now = deps.now ?? Date.now;

  // The second round only happens after an earlier attempt was proven to
  // have created no issue, or was a row that did not belong to this app.
  for (let round = 0; round < 2; round++) {
    let result;
    try {
      result = await deps.beginExport({
        p_task_id: taskId,
        p_expected_revision: expectedRevision,
        p_jira_site_url: deps.config.siteUrl,
        p_jira_project_id: deps.config.projectKey,
      });
    } catch {
      return {
        kind: "database_error",
        stage: "begin",
        error: { message: "Request failed" },
      };
    }

    if (result.error) {
      return { kind: "database_error", stage: "begin", error: result.error };
    }

    const data = result.data as
      | { should_send?: unknown; export?: unknown }
      | null;
    const record = parseExportRecord(data?.export);
    if (!record || typeof data?.should_send !== "boolean") {
      return { kind: "invalid_response" };
    }

    if (data.should_send) return sendExport(record, deps);

    const existing = await resolveExisting(record, deps, now());
    if (existing.kind !== "retry") return existing;
  }

  return { kind: "in_progress" };
}