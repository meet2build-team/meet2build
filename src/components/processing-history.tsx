import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatDateTime, modelLabel } from "@/lib/analysis";
import type {
  FailedTranscriptionRow,
  JiraExportRow,
  RunRow,
  VersionRow,
} from "@/lib/analysis-data";
import {
  transcriptionFailureMessages,
  type TranscriptionFailureCode,
} from "@/lib/transcription-failures";

type Props = {
  meetingId: string;
  // Newest first; the first one is the latest version.
  versions: VersionRow[];
  failedTranscriptions: FailedTranscriptionRow[];
  runs: RunRow[];
  exports: (JiraExportRow & { task_title: string })[];
};

type Entry = {
  key: string;
  time: string;
  kind: string;
  text: string;
  href?: string;
  external?: boolean;
  failed?: boolean;
};

// Everything that happened to a meeting, newest first (#73, FR-08): every
// transcript version, every failed transcription, every analysis run and
// every Jira export. A run opens on the analysis screen, which is read-only
// for earlier runs.
export function ProcessingHistory({
  meetingId,
  versions,
  failedTranscriptions,
  runs,
  exports,
}: Props) {
  const latestVersionId = versions[0]?.id;

  const entries: Entry[] = [
    ...failedTranscriptions.map((attempt) => ({
      key: `transcription-${attempt.id}`,
      time: attempt.created_at,
      kind: "Транскрипция",
      text: `Транскрипцията на „${attempt.file_name}“ не успя: ${
        transcriptionFailureMessages[attempt.failure_code as TranscriptionFailureCode] ??
        "възникна грешка"
      }`,
      failed: true,
    })),
    ...versions.map((version) => ({
      key: `version-${version.id}`,
      time: version.created_at,
      kind: "Текст",
      text: `Версия ${version.version_number} на текста`,
      href:
        version.id === latestVersionId
          ? `/meetings/${meetingId}`
          : `/meetings/${meetingId}?version=${version.id}`,
    })),
    ...runs.map((run) => ({
      key: `run-${run.id}`,
      time: run.created_at,
      kind: "Анализ",
      text:
        run.status === "failed"
          ? `Анализът на версия ${run.version_number} с ${modelLabel(run.model)} не успя${
              run.failure_reason ? `: ${run.failure_reason}` : ""
            }`
          : `Анализ на версия ${run.version_number} с ${modelLabel(run.model)}: ${run.proposal_count} ${
              run.proposal_count === 1 ? "задача" : "задачи"
            }`,
      href: `/meetings/${meetingId}/analysis?run=${run.id}`,
      failed: run.status === "failed",
    })),
    ...exports.map((row) => exportEntry(row)),
  ];

  // ISO times sort correctly as text; the newest comes first.
  entries.sort((a, b) => (a.time < b.time ? 1 : a.time > b.time ? -1 : 0));

  return (
    <ul className="flex flex-col divide-y rounded-xl border text-sm">
      {entries.map((entry) => (
        <li key={entry.key} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <Badge variant={entry.failed ? "destructive" : "secondary"}>{entry.kind}</Badge>
            {entry.href === undefined ? (
              <span className="break-words">{entry.text}</span>
            ) : entry.external ? (
              <a
                href={entry.href}
                target="_blank"
                rel="noopener noreferrer"
                className="break-words underline underline-offset-4"
              >
                {entry.text}
              </a>
            ) : (
              <Link href={entry.href} className="break-words underline-offset-4 hover:underline">
                {entry.text}
              </Link>
            )}
          </span>
          <span className="text-muted-foreground">{formatDateTime(entry.time)}</span>
        </li>
      ))}
    </ul>
  );
}

function exportEntry(row: JiraExportRow & { task_title: string }): Entry {
  const base = { key: `jira-${row.id}`, time: row.created_at, kind: "Jira" };
  const task = `„${row.task_title}“`;
  switch (row.status) {
    case "succeeded":
      return {
        ...base,
        text: `${task} е изпратена в Jira като ${row.jira_issue_key}`,
        href: row.issue_url ?? undefined,
        external: true,
      };
    case "failed":
      return {
        ...base,
        text: `${task} не беше изпратена в Jira${row.error_message ? `: ${row.error_message}` : ""}`,
        failed: true,
      };
    case "unknown":
      return { ...base, text: `${task}: Jira не потвърди дали е създадена`, failed: true };
    default:
      return { ...base, text: `${task} се изпраща в Jira` };
  }
}
