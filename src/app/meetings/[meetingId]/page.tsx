import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import type { UploadedAudioFile } from "@/components/audio-uploader";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { MeetingContent } from "@/components/meeting-content";
import { ProcessingHistory } from "@/components/processing-history";
import { EmptyState, ErrorState, LoadingState, NotFoundState } from "@/components/states";
import { TranscriptEditor, type TranscriptSegment } from "@/components/transcript-editor";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  loadFailedTranscriptions,
  loadJiraExports,
  loadRunTaskTitles,
  loadRuns,
  type FailedTranscriptionRow,
  type JiraExportRow,
  type RunRow,
} from "@/lib/analysis-data";
import { isUuid } from "@/lib/api/request";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Среща | Meet2Build",
};

type VersionRow = {
  id: string;
  version_number: number;
  created_at: string;
};

// One meeting: its latest transcript version, or the version picked from
// the history with ?version=<id>, and the version history (#30).
export default function MeetingPage({ params, searchParams }: PageProps<"/meetings/[meetingId]">) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Meeting params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Meeting({
  params,
  searchParams,
}: Pick<PageProps<"/meetings/[meetingId]">, "params" | "searchParams">) {
  // Supabase compares the token expiry with the current time, which Next.js
  // allows only at request time.
  await connection();
  const auth = await requireUser();
  if (auth === null) {
    redirect("/login");
  }

  const { meetingId } = await params;
  const { version: requestedVersionId } = await searchParams;
  if (!isUuid(meetingId)) {
    return <MeetingNotFound />;
  }

  // RLS hides meetings of projects the user is not a member of, so a missing
  // and an inaccessible meeting both show the not-found state.
  const meeting = await auth.supabase
    .from("meetings")
    .select("id, title, project_id")
    .eq("id", meetingId)
    .maybeSingle();

  if (meeting.error) {
    throw new Error("Failed to load the meeting", { cause: meeting.error });
  }
  if (!meeting.data) {
    return <MeetingNotFound />;
  }

  const [project, versions, audio] = await Promise.all([
    auth.supabase.from("projects").select("name").eq("id", meeting.data.project_id).maybeSingle(),
    auth.supabase
      .from("transcript_versions")
      .select("id, version_number, created_at")
      .eq("meeting_id", meetingId)
      .order("version_number", { ascending: false }),
    auth.supabase.rpc("list_uploaded_meeting_audio", {
      p_meeting_id: meetingId,
    }),
  ]);

  if (project.error) {
    throw new Error("Failed to load the project", { cause: project.error });
  }
  if (versions.error) {
    throw new Error("Failed to load the transcript versions", { cause: versions.error });
  }

  if (audio.error) {
    console.error("Failed to load uploaded audio", {
      code: audio.error.code,
    });
  }

  const uploadedAudio: UploadedAudioFile[] | null = audio.error
    ? null
    : ((audio.data ?? []) as UploadedAudioFile[]);

  const history: VersionRow[] = versions.data ?? [];
  const latest = history[0];
  const shown = history.find((version) => version.id === requestedVersionId) ?? latest;

  // The processing history (#73, FR-08): failed transcriptions, analysis
  // runs and Jira exports. If it cannot be read, the transcript is still
  // shown.
  let processing: {
    failedTranscriptions: FailedTranscriptionRow[];
    runs: RunRow[];
    exports: (JiraExportRow & { task_title: string })[];
  } | null = null;
  try {
    const [failedTranscriptions, runs] = await Promise.all([
      loadFailedTranscriptions(auth.supabase, meetingId),
      loadRuns(auth.supabase, history),
    ]);
    const taskTitles = await loadRunTaskTitles(
      auth.supabase,
      runs.map((run) => run.id),
    );
    const exports = await loadJiraExports(auth.supabase, [...taskTitles.keys()]);
    processing = {
      failedTranscriptions,
      runs,
      exports: exports.map((row) => ({ ...row, task_title: taskTitles.get(row.task_id) ?? "" })),
    };
  } catch (error) {
    console.error("Failed to load the processing history", error);
  }
  // Also shown before the first version, when a transcription has failed.
  const hasHistory = history.length > 0 || (processing?.failedTranscriptions.length ?? 0) > 0;

  let fullText = "";
  let segments: TranscriptSegment[] = [];
  if (shown) {
    const [text, rows] = await Promise.all([
      auth.supabase.from("transcript_versions").select("full_text").eq("id", shown.id).single(),
      auth.supabase
        .from("transcript_segments")
        .select("text, start_ms, end_ms, speaker_id")
        .eq("version_id", shown.id)
        .order("position", { ascending: true }),
    ]);
    if (text.error) {
      throw new Error("Failed to load the transcript", { cause: text.error });
    }
    if (rows.error) {
      throw new Error("Failed to load the transcript segments", { cause: rows.error });
    }
    fullText = text.data.full_text;
    segments = rows.data ?? [];
  }

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Breadcrumbs
          items={[
            { label: "Проекти", href: "/projects" },
            { label: project.data?.name ?? "Проект", href: `/projects/${meeting.data.project_id}` },
            { label: meeting.data.title },
          ]}
        />
        <h1 className="text-2xl font-semibold break-words">{meeting.data.title}</h1>
      </div>

      <section className="flex flex-col gap-4 rounded-xl border p-4">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold">Добави съдържание</h2>
          <p className="text-sm text-muted-foreground">
            Транскрипция е нужна само за аудиозапис. Текст и TXT файл се ползват директно.
          </p>
        </div>
        <MeetingContent
          meetingId={meetingId}
          latestVersionId={latest?.id ?? null}
          uploadedAudio={uploadedAudio}
        />
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Транскрипция</h2>
          {latest && (
            <Button asChild variant="outline" size="sm">
              <Link href={`/meetings/${meetingId}/analysis`}>Анализ с AI →</Link>
            </Button>
          )}
        </div>
        {shown ? (
          <TranscriptEditor
            key={shown.id}
            meetingId={meetingId}
            versionNumber={shown.version_number}
            isLatest={shown.id === latest.id}
            latestVersionId={latest.id}
            fullText={fullText}
            segments={segments}
          />
        ) : (
          <EmptyState
            title="Още няма текст за тази среща."
            description="Добави текст, TXT файл или аудиозапис. Транскрипция е нужна само за аудиото."
          />
        )}
      </section>

      {history.length > 0 && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">История на версиите</h2>
          <ul className="flex flex-col divide-y rounded-xl border text-sm">
            {history.map((version) => (
              <li key={version.id}>
                <Link
                  href={
                    version.id === latest.id
                      ? `/meetings/${meetingId}`
                      : `/meetings/${meetingId}?version=${version.id}`
                  }
                  aria-current={version.id === shown?.id ? "page" : undefined}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 transition-colors hover:bg-muted"
                >
                  <span className="flex items-center gap-2">
                    <span className="font-medium">Версия {version.version_number}</span>
                    {version.id === latest.id && <Badge variant="secondary">последна</Badge>}
                    {version.id === shown?.id && <Badge>отворена</Badge>}
                  </span>
                  <span className="text-muted-foreground">
                    {new Date(version.created_at).toLocaleString("bg-BG", {
                      day: "numeric",
                      month: "long",
                      hour: "2-digit",
                      minute: "2-digit",
                      timeZone: "Europe/Sofia",
                    })}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {hasHistory && (
        <section className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">История на обработката</h2>
          <p className="text-sm text-muted-foreground">
            Всичко, което се е случило със срещата, най-новото най-горе: версии на текста, неуспешни
            транскрипции, анализи и изпращания в Jira.
          </p>
          {processing ? (
            <ProcessingHistory
              meetingId={meetingId}
              versions={history}
              failedTranscriptions={processing.failedTranscriptions}
              runs={processing.runs}
              exports={processing.exports}
            />
          ) : (
            <ErrorState
              title="Историята не можа да се зареди."
              description="Текстът на срещата е наред. Опитай да презаредиш страницата."
            />
          )}
        </section>
      )}
    </div>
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
