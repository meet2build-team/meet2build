import { createClient } from "@/lib/supabase/client";
import type { ReviewStatus } from "@/lib/analysis-data";

// Editing, approving and rejecting a task proposal (#72). The database
// functions check the revision number themselves: a proposal changed by
// someone else in the meantime is refused with a conflict. The screen does
// not need the API from #22 and #23; if it is built, only this file changes.

export type TaskFields = {
  title: string;
  description: string;
  assignee: string;
  // "YYYY-MM-DD" from a date field, or "" for no due date.
  dueDate: string;
};

export type SavedTask = {
  id: string;
  revision: number;
  review_status: ReviewStatus;
};

export type TaskResult =
  | { ok: true; task: SavedTask }
  | { ok: false; message: string; conflict: boolean };

export function updateTask(taskId: string, expectedRevision: number, fields: TaskFields) {
  return run("update_task_proposal", {
    p_task_id: taskId,
    p_expected_revision: expectedRevision,
    p_title: fields.title.trim(),
    p_description: emptyToNull(fields.description),
    p_assignee: emptyToNull(fields.assignee),
    p_due_date: emptyToNull(fields.dueDate),
  });
}

export function approveTask(taskId: string, expectedRevision: number) {
  return run("approve_task_proposal", {
    p_task_id: taskId,
    p_expected_revision: expectedRevision,
  });
}

export function rejectTask(taskId: string, expectedRevision: number) {
  return run("reject_task_proposal", {
    p_task_id: taskId,
    p_expected_revision: expectedRevision,
  });
}

function emptyToNull(value: string) {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

const CONFLICT = "Task proposal revision conflict";

// The messages of the task proposal database functions.
const MESSAGES = new Map<string, string>([
  ["Task proposal not found", "Задачата не е намерена. Презареди страницата."],
  [CONFLICT, "Някой друг междувременно промени задачата. Зареди новата версия и опитай пак."],
  [
    "Task proposal is locked by Jira export",
    "Задачата вече е изпратена в Jira и не може да се променя.",
  ],
  ["Task title cannot be empty", "Заглавието не може да е празно."],
  ["Invalid due date", "Срокът не е валидна дата."],
]);

const DEFAULT_MESSAGE = "Промяната не беше записана. Опитай пак.";

export function translateTaskError(message: string) {
  return MESSAGES.get(message) ?? DEFAULT_MESSAGE;
}

async function run(
  name: string,
  args: Record<string, string | number | null>,
): Promise<TaskResult> {
  try {
    const { data, error } = await createClient().rpc(name, args);
    if (error) {
      return {
        ok: false,
        message: translateTaskError(error.message),
        conflict: error.message === CONFLICT,
      };
    }
    return { ok: true, task: data as SavedTask };
  } catch {
    return { ok: false, message: "Няма връзка със сървъра. Опитай пак.", conflict: false };
  }
}
