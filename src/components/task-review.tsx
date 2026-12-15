"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { JiraExportButton } from "@/components/jira-export-button";
import { TaskProposalCard } from "@/components/task-proposal-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { JiraExportRow, ProposalRow } from "@/lib/analysis-data";
import { approveTask, rejectTask, updateTask, type TaskResult } from "@/lib/tasks";

// Another proposal that probably describes the same task.
export type Duplicate = { id: string; title: string; where: string };

export type ReviewItem = {
  proposal: ProposalRow;
  duplicates: Duplicate[];
  lastExport: JiraExportRow | null;
};

// The proposals of one analysis run with editing, approval and rejection
// (#72). Only an approved proposal can be sent to Jira (#74).
export function TaskReview({ items }: { items: ReviewItem[] }) {
  return (
    <ul className="flex flex-col gap-4">
      {items.map((item) => (
        <li key={item.proposal.id}>
          <ReviewCard item={item} />
        </li>
      ))}
    </ul>
  );
}

// An export that is running, unknown or done locks the task in the database.
function isLockedByJira(lastExport: JiraExportRow | null) {
  return lastExport !== null && lastExport.status !== "failed";
}

function ReviewCard({ item }: { item: ReviewItem }) {
  const { proposal, duplicates, lastExport } = item;
  const router = useRouter();
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState(proposal.title);
  const [description, setDescription] = useState(proposal.description ?? "");
  const [assignee, setAssignee] = useState(proposal.assignee ?? "");
  const [dueDate, setDueDate] = useState(proposal.due_date ?? "");
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [notice, setNotice] = useState("");
  const [isConfirmingApprove, setIsConfirmingApprove] = useState(false);
  // Set when the task is sent to Jira on this page, before a reload.
  const [isExported, setIsExported] = useState(false);

  const locked = isExported || isLockedByJira(lastExport);
  const approved = proposal.review_status === "approved";
  const rejected = proposal.review_status === "rejected";

  async function apply(action: () => Promise<TaskResult>, onSaved?: (result: TaskResult) => void) {
    setError("");
    setIsConflict(false);
    setNotice("");
    setIsBusy(true);
    const result = await action();
    setIsBusy(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.conflict);
      return;
    }
    onSaved?.(result);
    router.refresh();
  }

  function startEditing() {
    setTitle(proposal.title);
    setDescription(proposal.description ?? "");
    setAssignee(proposal.assignee ?? "");
    setDueDate(proposal.due_date ?? "");
    setError("");
    setIsEditing(true);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (title.trim() === "") {
      setError("Заглавието не може да е празно.");
      return;
    }
    await apply(
      () => updateTask(proposal.id, proposal.revision, { title, description, assignee, dueDate }),
      (result) => {
        setIsEditing(false);
        // Changing an approved task sends it back to review.
        if (result.ok && approved && result.task.review_status === "pending_review") {
          setNotice("Задачата е променена и трябва да се одобри отново.");
        }
      },
    );
  }

  async function handleApprove() {
    if (duplicates.length > 0 && !isConfirmingApprove) {
      setIsConfirmingApprove(true);
      return;
    }
    setIsConfirmingApprove(false);
    await apply(() => approveTask(proposal.id, proposal.revision));
  }

  async function handleReject() {
    setIsConfirmingApprove(false);
    await apply(() => rejectTask(proposal.id, proposal.revision));
  }

  const messages = (
    <>
      {duplicates.length > 0 && (
        <Alert>
          <AlertDescription>
            <span className="font-medium">Възможен дубликат.</span> Прилича на:
            <ul className="mt-1 list-disc pl-5">
              {duplicates.map((duplicate) => (
                <li key={duplicate.id}>
                  „{duplicate.title}“ ({duplicate.where})
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {notice !== "" && (
        <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
          {notice}
        </p>
      )}
      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-col gap-2">
            {error}
            {isConflict && (
              <Button
                size="sm"
                variant="outline"
                className="self-start"
                onClick={() => {
                  setError("");
                  setIsConflict(false);
                  setIsEditing(false);
                  router.refresh();
                }}
              >
                Зареди новата версия
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}
    </>
  );

  if (isEditing) {
    const prefix = `task-${proposal.id}`;
    return (
      <form onSubmit={handleSave} className="flex flex-col gap-3 rounded-xl border p-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${prefix}-title`}>Заглавие</Label>
          <Input
            id={`${prefix}-title`}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            disabled={isBusy}
            required
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${prefix}-description`}>Описание</Label>
          <Textarea
            id={`${prefix}-description`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            disabled={isBusy}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${prefix}-assignee`}>Отговорник</Label>
            <Input
              id={`${prefix}-assignee`}
              value={assignee}
              onChange={(event) => setAssignee(event.target.value)}
              disabled={isBusy}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${prefix}-due`}>Срок</Label>
            <Input
              id={`${prefix}-due`}
              type="date"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              disabled={isBusy}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Откъсът от текста идва от анализа и не се променя.
          {approved && " Задачата е одобрена: след промяна трябва да се одобри отново."}
        </p>
        {messages}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={isBusy}>
            {isBusy ? "Запазване..." : "Запази"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setIsEditing(false)}
            disabled={isBusy}
          >
            Отказ
          </Button>
        </div>
      </form>
    );
  }

  return (
    <TaskProposalCard proposal={proposal}>
      {messages}

      {locked ? (
        <p className="text-xs text-muted-foreground">
          Задачата е изпратена в Jira, затова вече не се променя.
        </p>
      ) : isConfirmingApprove ? (
        <div className="flex flex-col gap-2 rounded-lg border border-amber-500/60 p-3">
          <p className="text-sm">Задачата прилича на друга. Да я одобря ли въпреки това?</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={handleApprove} disabled={isBusy}>
              Да, одобри
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setIsConfirmingApprove(false)}
              disabled={isBusy}
            >
              Отказ
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={handleApprove} disabled={isBusy || approved}>
            {approved ? "Одобрена" : "Одобри"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={handleReject}
            disabled={isBusy || rejected}
          >
            {rejected ? "Отхвърлена" : "Отхвърли"}
          </Button>
          <Button size="sm" variant="ghost" onClick={startEditing} disabled={isBusy}>
            Редактирай
          </Button>
        </div>
      )}

      <JiraExportButton
        taskId={proposal.id}
        revision={proposal.revision}
        approved={approved}
        lastExport={lastExport}
        onExport={() => setIsExported(true)}
      />
    </TaskProposalCard>
  );
}
