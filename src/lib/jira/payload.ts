import { isUuid } from "@/lib/api/request";
import {
  type AdfParagraph,
  adfDocument,
  cleanText,
  labeledParagraph,
  paragraphsFromText,
  truncateText,
} from "@/lib/jira/adf";
import type { JiraConfig } from "@/lib/jira/config";

// Jira limits the summary to 255 characters and the description to 32,767.
const maxSummaryLength = 255;
const maxDescriptionLength = 30_000;
const maxAssigneeLength = 200;

// Added to every exported issue, next to a label that holds the task ID.
export const exportLabel = "meet2build";

// The label m2b-<task ID> marks the Jira issue of one task. Jira has no
// idempotency key, so searching for this label is how a lost reply is
// verified. A task ID is a UUID, so the label has no spaces and cannot change
// the search query.
export function taskLabel(taskId: string) {
  return `m2b-${taskId.toLowerCase()}`;
}

export type TaskSnapshot = {
  id: string;
  revision: number;
  title: string;
  description: string | null;
  assignee: string | null;
  dueDate: string | null;
};

export type JiraIssuePayload = { fields: Record<string, unknown> };

function optionalString(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : undefined;
}

// Reads the task_snapshot that begin_jira_export stored: a copy of the
// task_proposals row at the approved revision. Returns null when it does not
// have the expected shape. The transcript, the source offsets and the
// analysis run are not read, so no meeting content reaches Jira.
export function parseTaskSnapshot(value: unknown): TaskSnapshot | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;

  const description = optionalString(row.description);
  const assignee = optionalString(row.assignee);
  const dueDate = optionalString(row.due_date);

  if (
    !isUuid(row.id) ||
    typeof row.revision !== "number" ||
    !Number.isInteger(row.revision) ||
    typeof row.title !== "string" ||
    cleanText(row.title).trim() === "" ||
    description === undefined ||
    assignee === undefined ||
    dueDate === undefined ||
    (dueDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate))
  ) {
    return null;
  }

  return {
    id: row.id,
    revision: row.revision,
    title: row.title,
    description,
    assignee,
    dueDate,
  };
}

// Builds the body of POST /rest/api/3/issue. The issue is never assigned:
// the suggested assignee is only written in the description. The due date is
// written in the description too, and goes into Jira's Due date field only
// when JIRA_SET_DUE_DATE is "true", because a project can leave that field
// off its create screen and Jira then rejects the whole issue.
export function buildIssuePayload(
  task: TaskSnapshot,
  settings: Pick<JiraConfig, "projectKey" | "issueType" | "setDueDate">,
): JiraIssuePayload {
  const summary = truncateText(
    cleanText(task.title).replace(/\s+/g, " ").trim(),
    maxSummaryLength,
  );

  const content: AdfParagraph[] = [];

  if (task.description) {
    content.push(
      ...paragraphsFromText(truncateText(task.description, maxDescriptionLength)),
    );
  }

  const assignee = cleanText(task.assignee ?? "").trim();
  if (assignee !== "") {
    content.push(
      labeledParagraph(
        "Suggested assignee",
        truncateText(assignee, maxAssigneeLength),
      ),
    );
  }

  if (task.dueDate) {
    content.push(labeledParagraph("Due date", task.dueDate));
  }

  content.push(
    ...paragraphsFromText(
      `Exported from Meet2Build. Task ID: ${task.id}, revision ${task.revision}.`,
    ),
  );

  const fields: Record<string, unknown> = {
    project: { key: settings.projectKey },
    issuetype: { name: settings.issueType },
    summary,
    description: adfDocument(content),
    labels: [exportLabel, taskLabel(task.id)],
  };

  if (settings.setDueDate && task.dueDate) {
    fields.duedate = task.dueDate;
  }

  return { fields };
}