import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AnalysisComparison } from "@/components/analysis-comparison";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { EmptyState, LoadingState, NotFoundState } from "@/components/states";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { formatDateTime, modelLabel } from "@/lib/analysis";
import { loadMeetingAnalyses, loadRunProposals, type RunRow } from "@/lib/analysis-data";
import { isUuid } from "@/lib/api/request";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Сравнение на анализи | Meet2Build",
};

const SELECT_CLASS = "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm";

// Two analysis runs of the same transcript version side by side (#71):
// ?a=<run id>&b=<run id>. Without them, the newest run is compared with the
// newest other run of the same version.
export default function ComparePage({
  params,
  searchParams,
}: PageProps<"/meetings/[meetingId]/analysis/compare">) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Compare params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Compare({
  params,
  searchParams,
}: Pick<PageProps<"/meetings/[meetingId]/analysis/compare">, "params" | "searchParams">) {
  // Supabase compares the token expiry with the current time, which Next.js
  // allows only at request time.
  await connection();
  const auth = await requireUser();
  if (auth === null) {
    redirect("/login");
  }

  const { meetingId } = await params;
  const { a: requestedA, b: requestedB } = await searchParams;
  if (!isUuid(meetingId)) {
    return <MeetingNotFound />;
  }

  const data = await loadMeetingAnalyses(auth.supabase, meetingId);
  if (data === null) {
    return <MeetingNotFound />;
  }

  const { meeting, projectName, runs } = data;
  const left = runs.find((run) => run.id === requestedA) ?? runs[0];
  const right =
    runs.find((run) => run.id === requestedB && run.id !== left?.id) ??
    runs.find((run) => run.id !== left?.id && run.transcript_version_id === left?.transcript_version_id);
  const sameVersion =
    left !== undefined && right !== undefined && left.transcript_version_id === right.transcript_version_id;

  const hasFailedRun =
    left?.status === "failed" || right?.status === "failed";

  const proposals =
    left && right && sameVersion && !hasFailedRun
      ? await loadRunProposals(auth.supabase, [left, right])
      : [];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Breadcrumbs
          items={[
            { label: "Проекти", href: "/projects" },
            { label: projectName, href: `/projects/${meeting.project_id}` },
            { label: meeting.title, href: `/meetings/${meetingId}` },
            { label: "Анализ с AI", href: `/meetings/${meetingId}/analysis` },
            { label: "Сравнение" },
          ]}
        />
        <h1 className="text-2xl font-semibold break-words">Сравнение на два анализа</h1>
        <p className="text-sm text-muted-foreground">
          Един и същ текст, прочетен от два езикови модела. Избери кой анализ продължава към
          прегледа на задачите.
        </p>
      </div>

      {runs.length < 2 || left === undefined ? (
        <EmptyState
          title="Няма какво да се сравни."
          description="Анализирай една и съща версия на текста и с двата модела."
          action={
            <Button asChild variant="outline">
              <Link href={`/meetings/${meetingId}/analysis`}>Към анализа</Link>
            </Button>
          }
        />
      ) : (
        <>
          <RunPicker meetingId={meetingId} runs={runs} leftId={left.id} rightId={right?.id} />

          {right === undefined ? (
            <EmptyState
              title="Тази версия е анализирана само с един модел."
              description="Анализирай я и с другия модел или избери два анализа отгоре."
            />
          ) : !sameVersion ? (
            <Alert variant="destructive">
              <AlertDescription>
                Може да се сравняват само анализи на една и съща версия на текста. Избраните са на
                версия {left.version_number} и версия {right.version_number}.
              </AlertDescription>
                        </Alert>
          ) : hasFailedRun ? (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col gap-2">
                <p>
                  Сравнението изисква два успешни анализа на една и съща
                  версия. Един или и двата избрани анализа са неуспешни.
                </p>
                {[left, right]
                  .filter((run) => run.status === "failed")
                  .map((run) => (
                    <p key={run.id}>
                      {modelLabel(run.model)}:{" "}
                      {run.failure_reason ?? "Причината не е записана."}
                    </p>
                  ))}
                <Link
                  href={`/meetings/${meetingId}/analysis`}
                  className="underline"
                >
                  Към анализите
                </Link>
              </AlertDescription>
            </Alert>
          ) : (
            <AnalysisComparison
              meetingId={meetingId}
              left={{
                run: left,
                proposals: proposals.filter((proposal) => proposal.analysis_run_id === left.id),
              }}
              right={{
                run: right,
                proposals: proposals.filter((proposal) => proposal.analysis_run_id === right.id),
              }}
            />
          )}
        </>
      )}
    </div>
  );
}

// A plain GET form: choosing two runs and pressing the button opens
// ?a=<id>&b=<id>.
function RunPicker({
  meetingId,
  runs,
  leftId,
  rightId,
}: {
  meetingId: string;
  runs: RunRow[];
  leftId: string;
  rightId: string | undefined;
}) {
  return (
    <form
      method="get"
      action={`/meetings/${meetingId}/analysis/compare`}
      className="flex flex-col gap-2 rounded-xl border p-4 sm:flex-row sm:items-end"
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="compare-a">Първи анализ</Label>
        <select id="compare-a" name="a" defaultValue={leftId} className={SELECT_CLASS}>
          {runs.map((run) => (
            <option key={run.id} value={run.id}>
              {runLabel(run)}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="compare-b">Втори анализ</Label>
        <select id="compare-b" name="b" defaultValue={rightId ?? ""} className={SELECT_CLASS}>
          {rightId === undefined && <option value="">Избери</option>}
          {runs.map((run) => (
            <option key={run.id} value={run.id}>
              {runLabel(run)}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" variant="outline">
        Сравни
      </Button>
    </form>
  );
}

function runLabel(run: RunRow) {
  const statusLabel = run.status === "failed" ? " · неуспешен" : "";

  return `Версия ${run.version_number} · ${modelLabel(run.model)} · ${formatDateTime(run.created_at)}${statusLabel}`;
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
