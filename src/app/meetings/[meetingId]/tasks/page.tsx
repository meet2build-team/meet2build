import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { EmptyState, LoadingState, NotFoundState } from "@/components/states";
import { TaskReview, type ReviewItem } from "@/components/task-review";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { REVIEW_STATUS_LABELS, formatDateTime, modelLabel } from "@/lib/analysis";
import {
  loadJiraExports,
  loadMeetingAnalyses,
  loadRunProposals,
  type JiraExportRow,
  type RunRow,
} from "@/lib/analysis-data";
import { isUuid } from "@/lib/api/request";
import { requireUser } from "@/lib/auth";
import { isSimilar } from "@/lib/proposal-similarity";

export const metadata: Metadata = {
  title: "Преглед на задачите | Meet2Build",
};

const SELECT_CLASS = "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm";

// The task review of one analysis run (#72): ?run=<id>, the newest run by
// default. The comparison (#71) links here with the run the user picked.
export default function TasksPage({ params, searchParams }: PageProps<"/meetings/[meetingId]/tasks">) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Tasks params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Tasks({
  params,
  searchParams,
}: Pick<PageProps<"/meetings/[meetingId]/tasks">, "params" | "searchParams">) {
  // Supabase compares the token expiry with the current time, which Next.js
  // allows only at request time.
  await connection();
  const auth = await requireUser();
  if (auth === null) {
    redirect("/login");
  }

  const { meetingId } = await params;
  const { run: requestedRunId } = await searchParams;
  if (!isUuid(meetingId)) {
    return <MeetingNotFound />;
  }

  const data = await loadMeetingAnalyses(auth.supabase, meetingId);
  if (data === null) {
    return <MeetingNotFound />;
  }

  const { meeting, projectName, runs } = data;
  const selected = runs.find((run) => run.id === requestedRunId) ?? runs[0];

  // Duplicates are looked for in the selected run and among the approved
  // proposals of the meeting's other runs, so every run is read.
  const allProposals = selected ? await loadRunProposals(auth.supabase, runs) : [];
  const proposals = allProposals.filter((proposal) => proposal.analysis_run_id === selected?.id);
  const exports = await loadJiraExports(
    auth.supabase,
    proposals.map((proposal) => proposal.id),
  );

  // Exports come newest first, so the first one of each task is its latest.
  const lastExports = new Map<string, JiraExportRow>();
  for (const row of exports) {
    if (!lastExports.has(row.task_id)) {
      lastExports.set(row.task_id, row);
    }
  }

  const runsById = new Map<string, RunRow>(runs.map((run) => [run.id, run]));
  const items: ReviewItem[] = proposals.map((proposal) => ({
    proposal,
    lastExport: lastExports.get(proposal.id) ?? null,
    duplicates: allProposals
      .filter(
        (other) =>
          other.id !== proposal.id &&
          (other.analysis_run_id === proposal.analysis_run_id ||
            other.review_status === "approved") &&
          isSimilar(proposal, other),
      )
      .map((other) => {
        const otherRun = runsById.get(other.analysis_run_id);
        return {
          id: other.id,
          title: other.title,
          where:
            other.analysis_run_id === proposal.analysis_run_id
              ? "в този анализ"
              : `одобрена в анализа с ${otherRun ? modelLabel(otherRun.model) : "друг модел"}, версия ${otherRun?.version_number ?? "?"}`,
        };
      }),
  }));

  const counts = new Map<string, number>();
  for (const proposal of proposals) {
    counts.set(proposal.review_status, (counts.get(proposal.review_status) ?? 0) + 1);
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Breadcrumbs
          items={[
            { label: "Проекти", href: "/projects" },
            { label: projectName, href: `/projects/${meeting.project_id}` },
            { label: meeting.title, href: `/meetings/${meetingId}` },
            { label: "Задачи" },
          ]}
        />
        <h1 className="text-2xl font-semibold break-words">Преглед на задачите</h1>
        <p className="text-sm text-muted-foreground">
          Провери всяка задача и откъса ѝ, поправи я при нужда и я одобри или отхвърли. Само
          одобрена задача може да се изпрати в Jira.
        </p>
      </div>

      {selected === undefined ? (
        <EmptyState
          title="Още няма анализи на тази среща."
          description="Задачите идват от анализа с AI."
          action={
            <Button asChild variant="outline">
              <Link href={`/meetings/${meetingId}/analysis`}>Към анализа</Link>
            </Button>
          }
        />
      ) : (
        <>
          <RunPicker meetingId={meetingId} runs={runs} selectedId={selected.id} />

          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm text-muted-foreground">
                Версия {selected.version_number} · {modelLabel(selected.model)} ·{" "}
                {formatDateTime(selected.created_at)}
              </p>
              <Button asChild variant="outline" size="sm">
                <Link href={`/meetings/${meetingId}/analysis?run=${selected.id}`}>
                  Към анализа
                </Link>
              </Button>
            </div>

            {selected.status === "failed" ? (
              <Alert variant="destructive">
                <AlertDescription>
                  Този анализ не успя и няма задачи за преглед.
                  {selected.failure_reason ? ` Причина: ${selected.failure_reason}` : ""}
                </AlertDescription>
              </Alert>
            ) : proposals.length === 0 ? (
              <EmptyState
                title="Няма открити задачи."
                description="Моделът не намери задачи в тази среща."
              />
            ) : (
              <>
                <p className="text-sm">
                  {(["pending_review", "approved", "rejected"] as const)
                    .map((status) => `${REVIEW_STATUS_LABELS[status]}: ${counts.get(status) ?? 0}`)
                    .join(" · ")}
                </p>
                <TaskReview items={items} />
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}

// A plain GET form that opens ?run=<id>.
function RunPicker({
  meetingId,
  runs,
  selectedId,
}: {
  meetingId: string;
  runs: RunRow[];
  selectedId: string;
}) {
  return (
    <form
      method="get"
      action={`/meetings/${meetingId}/tasks`}
      className="flex flex-col gap-2 rounded-xl border p-4 sm:flex-row sm:items-end"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="tasks-run">Задачите от анализ</Label>
        <select id="tasks-run" name="run" defaultValue={selectedId} className={SELECT_CLASS}>
          {runs.map((run) => (
            <option key={run.id} value={run.id}>
              {`Версия ${run.version_number} · ${modelLabel(run.model)} · ${formatDateTime(run.created_at)}`}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" variant="outline">
        Покажи
      </Button>
    </form>
  );
}

function MeetingNotFound() {
  return (
    <NotFoundState
      title="Срещата не е намерена."
      description="Може да е изтрита или да не си член на проекта ѝ."
      action={
        <Button asChild variant="outline">
          <Link href="/projects">Към проектите</Link>
        </Button>
      }
    />
  );
}
