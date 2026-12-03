"use client";

import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { JiraExportRow } from "@/lib/analysis-data";
import { checkJiraExport, exportTaskToJira, type JiraExportState } from "@/lib/jira";

type Props = {
  taskId: string;
  // The approved revision that is sent to Jira.
  revision: number;
  approved: boolean;
  // The newest stored export of the task, if any.
  lastExport: JiraExportRow | null;
};

function initialState(lastExport: JiraExportRow | null): JiraExportState | null {
  if (lastExport === null) {
    return null;
  }
  if (lastExport.status === "succeeded" && lastExport.jira_issue_key) {
    return {
      status: "created",
      issueKey: lastExport.jira_issue_key,
      issueUrl: lastExport.issue_url ?? "",
    };
  }
  if (lastExport.status === "unknown" || lastExport.status === "processing") {
    return { status: "unknown" };
  }
  return null;
}

// Sends an approved task to Jira (#74). While the request runs the button is
// disabled, so the task cannot be sent twice. An exported task shows its
// Jira link instead of the button. When Jira did not confirm the export, a
// new export is allowed only after "Провери" confirms that no issue exists.
export function JiraExportButton({ taskId, revision, approved, lastExport }: Props) {
  const [state, setState] = useState<JiraExportState | null>(() => initialState(lastExport));
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(
    lastExport?.status === "failed" && lastExport.error_message
      ? `Последният опит не успя: ${lastExport.error_message}`
      : "",
  );
  const [notAvailable, setNotAvailable] = useState(false);

  async function handleExport() {
    setError("");
    setNotice("");
    setIsBusy(true);
    const result = await exportTaskToJira(taskId, revision);
    setIsBusy(false);
    if (!result.ok) {
      setError(result.message);
      setNotAvailable(result.notAvailable);
      return;
    }
    setState(result.data);
  }

  async function handleCheck() {
    setError("");
    setNotice("");
    setIsBusy(true);
    const result = await checkJiraExport(taskId);
    setIsBusy(false);
    if (!result.ok) {
      setError(result.message);
      setNotAvailable(result.notAvailable);
      return;
    }
    if (result.data.status === "not_created") {
      setState(null);
      setNotice("Задачата не е създадена в Jira. Можеш да я изпратиш отново.");
      return;
    }
    if (result.data.status === "unknown") {
      setNotice("Jira още не дава отговор. Провери отново след малко.");
    }
    setState(result.data);
  }

  if (state?.status === "created") {
    return (
      <p className="text-sm">
        В Jira:{" "}
        {state.issueUrl ? (
          <a
            href={state.issueUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium underline underline-offset-4"
          >
            {state.issueKey}
          </a>
        ) : (
          <span className="font-medium">{state.issueKey}</span>
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {state?.status === "unknown" ? (
        <>
          <Alert>
            <AlertDescription>
              Jira не потвърди дали задачата е създадена. Провери, преди да я изпратиш отново,
              за да не стане два пъти.
            </AlertDescription>
          </Alert>
          <Button size="sm" variant="outline" className="self-start" onClick={handleCheck} disabled={isBusy}>
            {isBusy ? "Проверяване..." : "Провери"}
          </Button>
        </>
      ) : (
        <>
          <Button
            size="sm"
            variant="outline"
            className="self-start"
            onClick={handleExport}
            disabled={!approved || isBusy || notAvailable}
          >
            {isBusy ? "Изпращане..." : "Изпрати в Jira"}
          </Button>
          {!approved && (
            <p className="text-xs text-muted-foreground">
              Само одобрена задача може да се изпрати в Jira.
            </p>
          )}
        </>
      )}
      {notice !== "" && <p className="text-sm text-muted-foreground">{notice}</p>}
      {error !== "" &&
        (notAvailable ? (
          <p className="text-sm text-muted-foreground">{error}</p>
        ) : (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ))}
    </div>
  );
}
