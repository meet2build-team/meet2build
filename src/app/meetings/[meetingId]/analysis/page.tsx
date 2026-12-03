import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { AnalysisStarter } from "@/components/analysis-starter";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { EmptyState, LoadingState, NotFoundState } from "@/components/states";
import { TaskProposalCard } from "@/components/task-proposal-card";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime, modelLabel } from "@/lib/analysis";
import { loadMeetingAnalyses, loadRunProposals, type RunRow } from "@/lib/analysis-data";
import { isUuid } from "@/lib/api/request";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Анализ с AI | Meet2Build",
};

// The AI analysis of a meeting (#70): start a run on a transcript version
// with a language model, list the earlier runs, and show the picked run
// (?run=<id>, the newest by default) with its summary, decisions and task
// proposals. Earlier runs are read-only.
export default function AnalysisPage({
  params,
  searchParams,
}: PageProps<"/meetings/[meetingId]/analysis">) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Analysis params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Analysis({
  params,
  searchParams,
}: Pick<PageProps<"/meetings/[meetingId]/analysis">, "params" | "searchParams">) {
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

  const { meeting, projectName, versions, runs } = data;
  const selected = runs.find((run) => run.id === requestedRunId) ?? runs[0];
  const proposals = selected ? await loadRunProposals(auth.supabase, [selected]) : [];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Breadcrumbs
          items={[
            { label: "Проекти", href: "/projects" },
            { label: projectName, href: `/projects/${meeting.project_id}` },
            { label: meeting.title, href: `/meetings/${meetingId}` },
            { label: "Анализ с AI" },
          ]}
        />
        <h1 className="text-2xl font-semibold break-words">Анализ с AI</h1>
        <p className="text-sm text-muted-foreground">
          Езиковият модел чете текста на срещата и предлага обобщение, решения и задачи.
        </p>
      </div>

      {versions.length === 0 ? (
        <EmptyState
          title="Още няма текст за анализ."
          description="Първо добави текст, TXT файл или аудиозапис на срещата."
          action={
            <Button asChild variant="outline">
              <Link href={`/meetings/${meetingId}`}>Към срещата</Link>
            </Button>
          }
        />
      ) : (
        <section className="flex flex-col gap-4 rounded-xl border p-4">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold">Нов анализ</h2>
            <p className="text-sm text-muted-foreground">
              Една и съща версия може да се анализира и с двата модела, за да се сравнят.
            </p>
          </div>
          <AnalysisStarter meetingId={meetingId} versions={versions} />
        </section>
      )}

      {versions.length > 0 && (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Анализи</h2>
            {runs.length >= 2 && selected && (
              <Button asChild variant="outline" size="sm">
                <Link href={`/meetings/${meetingId}/analysis/compare?a=${selected.id}`}>
                  Сравни два анализа →
                </Link>
              </Button>
            )}
          </div>
          {runs.length === 0 ? (
            <EmptyState
              title="Още няма анализи."
              description="Избери версия и модел и натисни „Анализирай“."
            />
          ) : (
            <RunList meetingId={meetingId} runs={runs} selectedId={selected?.id} />
          )}
        </section>
      )}

      {selected && (
        <section className="flex flex-col gap-6">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex flex-col gap-1">
              <h2 className="text-lg font-semibold">Резултат</h2>
              <p className="text-sm text-muted-foreground">
                Версия {selected.version_number} · {modelLabel(selected.model)} ·{" "}
                {formatDateTime(selected.created_at)}
                {selected.id !== runs[0].id && " · по-стар анализ, само за четене"}
              </p>
            </div>
            {selected.status !== "failed" && proposals.length > 0 && (
              <Button asChild size="sm">
                <Link href={`/meetings/${meetingId}/tasks?run=${selected.id}`}>
                  Прегледай задачите →
                </Link>
              </Button>
            )}
          </div>

          {selected.status === "failed" ? (
            <Alert variant="destructive">
              <AlertDescription>
                Анализът не успя.{" "}
                {selected.failure_reason
                  ? `Причина: ${selected.failure_reason}`
                  : "Сървърът не записа причината."}
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <h3 className="font-medium">Обобщение</h3>
                {selected.summary ? (
                  <p className="text-sm break-words whitespace-pre-wrap">{selected.summary}</p>
                ) : (
                  <p className="text-sm text-muted-foreground">Моделът не върна обобщение.</p>
                )}
              </div>

              <div className="flex flex-col gap-2">
                <h3 className="font-medium">Решения</h3>
                {selected.decisions.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-5 text-sm">
                    {selected.decisions.map((decision, index) => (
                      <li key={index} className="break-words">
                        {decision}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-muted-foreground">Няма записани решения.</p>
                )}
              </div>

              <div className="flex flex-col gap-3">
                <h3 className="font-medium">Предложени задачи ({proposals.length})</h3>
                {proposals.length === 0 ? (
                  <EmptyState
                    title="Няма открити задачи."
                    description="Моделът не намери задачи в тази среща. Това не е грешка."
                  />
                ) : (
                  <div className="flex flex-col gap-3">
                    {proposals.map((proposal) => (
                      <TaskProposalCard key={proposal.id} proposal={proposal} />
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}

function RunList({
  meetingId,
  runs,
  selectedId,
}: {
  meetingId: string;
  runs: RunRow[];
  selectedId: string | undefined;
}) {
  return (
    <ul className="flex flex-col divide-y rounded-xl border text-sm">
      {runs.map((run) => (
        <li key={run.id}>
          <Link
            href={`/meetings/${meetingId}/analysis?run=${run.id}`}
            aria-current={run.id === selectedId ? "page" : undefined}
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-muted"
          >
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">Версия {run.version_number}</span>
              <span>· {modelLabel(run.model)}</span>
              <span className="text-muted-foreground">
                · {run.proposal_count} {run.proposal_count === 1 ? "задача" : "задачи"}
              </span>
              {run.status === "failed" && <Badge variant="destructive">неуспешен</Badge>}
              {run.id === selectedId && <Badge>отворен</Badge>}
            </span>
            <span className="text-muted-foreground">{formatDateTime(run.created_at)}</span>
          </Link>
        </li>
      ))}
    </ul>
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
