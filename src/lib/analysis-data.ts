import { getPassages, type Passage, type SourceRange } from "@/lib/excerpt";
import type { createClient } from "@/lib/supabase/server";

// Reads a meeting's analysis runs, their task proposals and the Jira exports
// for the server components of the analysis screen (#70), the comparison
// (#71), the task review (#72) and the processing history (#73). Every query
// runs as the signed-in user, so RLS hides the meetings of projects the user
// is not a member of.

type Supabase = Awaited<ReturnType<typeof createClient>>;

export type ReviewStatus = "pending_review" | "approved" | "rejected";

export type VersionRow = {
  id: string;
  version_number: number;
  created_at: string;
};

export type RunRow = {
  id: string;
  transcript_version_id: string;
  model: string;
  created_at: string;
  summary: string | null;
  decisions: string[];
  // "succeeded" or "failed" (#63); a failed run has soon as the columns exist.
  status?: string | null;
  failure_reason?: string | null;
  prompt_version?: string | null;
  // Filled in here: the version number and how many proposals the run has.
  version_number: number;
  proposal_count: number;
};

export type ProposalRow = {
  id: string;
  analysis_run_id: string;
  // The transcript version the proposal's run analysed.
  transcript_version_id: string;
  title: string;
  description: string | null;
  assignee: string | null;
  due_date: string | null;
  source_start: number | null;
  source_end: number | null;
  revision: number;
  review_status: ReviewStatus;
  created_at: string;
  passages: Passage[];
  sources: SourceRange[];
};

export type JiraExportRow = {
  id: string;
  task_id: string;
  status: "processing" | "succeeded" | "failed" | "unknown";
  jira_issue_key: string | null;
  // Built from the Jira site and the issue key; null until it succeeded.
  issue_url: string | null;
  error_message: string | null;
  created_at: string;
};

export type MeetingAnalyses = {
  meeting: { id: string; title: string; project_id: string };
  projectName: string;
  versions: VersionRow[];
  runs: RunRow[];
};

// null when the meeting does not exist or the user cannot see it.
export async function loadMeetingAnalyses(
  supabase: Supabase,
  meetingId: string,
): Promise<MeetingAnalyses | null> {
  const meeting = await supabase
    .from("meetings")
    .select("id, title, project_id")
    .eq("id", meetingId)
    .maybeSingle();

  if (meeting.error) {
    throw new Error("Failed to load the meeting", { cause: meeting.error });
  }
  if (!meeting.data) {
    return null;
  }

  const [project, versions] = await Promise.all([
    supabase.from("projects").select("name").eq("id", meeting.data.project_id).maybeSingle(),
    supabase
      .from("transcript_versions")
      .select("id, version_number, created_at")
      .eq("meeting_id", meetingId)
      .order("version_number", { ascending: false }),
  ]);

  if (project.error) {
    throw new Error("Failed to load the project", { cause: project.error });
  }
  if (versions.error) {
    throw new Error("Failed to load the transcript versions", { cause: versions.error });
  }

  const versionRows: VersionRow[] = versions.data ?? [];

  return {
    meeting: meeting.data,
    projectName: project.data?.name ?? "Проект",
    versions: versionRows,
    runs: await loadRuns(supabase, versionRows),
  };
}

// The analysis runs of the given transcript versions, newest first, with the
// version number and the number of proposals of each run.
export async function loadRuns(supabase: Supabase, versions: VersionRow[]): Promise<RunRow[]> {
  if (versions.length === 0) {
    return [];
  }

  const versionNumbers = new Map<string, number>(
    versions.map((version) => [version.id, version.version_number]),
  );

  const runRows = await supabase
    .from("analysis_runs")
    .select("*")
    .in("transcript_version_id", [...versionNumbers.keys()])
    .order("created_at", { ascending: false })
    .order("id");

  if (runRows.error) {
    throw new Error("Failed to load the analysis runs", { cause: runRows.error });
  }

  const runIds: string[] = (runRows.data ?? []).map((run) => run.id);
  const counts = new Map<string, number>();
  if (runIds.length > 0) {
    const proposals = await supabase
      .from("task_proposals")
      .select("analysis_run_id")
      .in("analysis_run_id", runIds);

    if (proposals.error) {
      throw new Error("Failed to count the task proposals", { cause: proposals.error });
    }
    for (const proposal of proposals.data ?? []) {
      const runId: string = proposal.analysis_run_id;
      counts.set(runId, (counts.get(runId) ?? 0) + 1);
    }
  }

  return (runRows.data ?? []).map((run) => ({
    ...run,
    decisions: run.decisions ?? [],
    version_number: versionNumbers.get(run.transcript_version_id) ?? 0,
    proposal_count: counts.get(run.id) ?? 0,
  })) as RunRow[];
}

// The proposals of the given runs, each with its source excerpt cut from the
// transcript version that run analysed, not from the latest version.
export async function loadRunProposals(
  supabase: Supabase,
  runs: Pick<RunRow, "id" | "transcript_version_id">[],
): Promise<ProposalRow[]> {
  if (runs.length === 0) {
    return [];
  }

  const versionIds = [...new Set(runs.map((run) => run.transcript_version_id))];
  const [proposals, texts] = await Promise.all([
    supabase
      .from("task_proposals")
      .select(
        "id, analysis_run_id, title, description, assignee, due_date, source_start, source_end, revision, review_status, created_at",
      )
      .in(
        "analysis_run_id",
        runs.map((run) => run.id),
      )
      // Proposals of one run share created_at, so the ID keeps the order stable.
      .order("created_at", { ascending: true })
      .order("id"),
    supabase.from("transcript_versions").select("id, full_text").in("id", versionIds),
  ]);

  if (proposals.error) {
    throw new Error("Failed to load the task proposals", { cause: proposals.error });
  }
  if (texts.error) {
    throw new Error("Failed to load the analysed transcript", { cause: texts.error });
  }

  const textByVersion = new Map<string, string>(
    (texts.data ?? []).map((version) => [version.id, version.full_text]),
  );
  const rangesByTask = await loadSourceRanges(
    supabase,
    (proposals.data ?? []).map((proposal) => proposal.id),
  );
  const versionByRun = new Map<string, string>(
    runs.map((run) => [run.id, run.transcript_version_id]),
  );

  return (proposals.data ?? []).map((proposal) => {
    const versionId = versionByRun.get(proposal.analysis_run_id) ?? "";
    const text = textByVersion.get(versionId) ?? "";
    const sources = rangesByTask.get(proposal.id) ?? firstSource(proposal);
    return {
      ...proposal,
      transcript_version_id: versionId,
      passages: getPassages(text, sources),
      sources,
    } as ProposalRow;
  });
}
async function loadSourceRanges(supabase: Supabase, taskIds: string[]) {
  const ranges = new Map<string, SourceRange[]>();
  if (taskIds.length === 0) {
    return ranges;
  }

  const sources = await supabase
    .from("task_proposal_sources")
    .select("task_id, source_start, source_end")
    .in("task_id", taskIds)
    .order("task_id")
    .order("position");

  if (sources.error) {
    throw new Error("Failed to load the task sources", { cause: sources.error });
  }
  for (const source of sources.data ?? []) {
    const list = ranges.get(source.task_id) ?? [];
    list.push({ start: source.source_start, end: source.source_end });
    ranges.set(source.task_id, list);
  }
  return ranges;
}
function firstSource(proposal: { source_start: number | null; source_end: number | null }) {
  return proposal.source_start === null || proposal.source_end === null
    ? []
    : [{ start: proposal.source_start, end: proposal.source_end }];
}

const EXPORT_COLUMNS = "id, task_id, status, jira_site_url, jira_issue_key, error_message, created_at";

type ExportQueryRow = {
  id: string;
  task_id: string;
  status: JiraExportRow["status"];
  jira_site_url: string;
  jira_issue_key: string | null;
  error_message: string | null;
  created_at: string;
};

function toJiraExport(row: ExportQueryRow): JiraExportRow {
  const site = row.jira_site_url.replace(/\/+$/, "");
  return {
    id: row.id,
    task_id: row.task_id,
    status: row.status,
    jira_issue_key: row.jira_issue_key,
    issue_url: row.jira_issue_key ? `${site}/browse/${row.jira_issue_key}` : null,
    error_message: row.error_message,
    created_at: row.created_at,
  };
}

// Every Jira export of the given tasks, newest first (#74). A task has at
// most one export that is processing, unknown or succeeded; failed exports
// can repeat.
export async function loadJiraExports(
  supabase: Supabase,
  taskIds: string[],
): Promise<JiraExportRow[]> {
  if (taskIds.length === 0) {
    return [];
  }

  const exports = await supabase
    .from("jira_exports")
    .select(EXPORT_COLUMNS)
    .in("task_id", taskIds)
    .order("created_at", { ascending: false });

  if (exports.error) {
    throw new Error("Failed to load the Jira exports", { cause: exports.error });
  }

  return ((exports.data ?? []) as ExportQueryRow[]).map(toJiraExport);
}

// A failed audio transcription (FR-08). failure_code is one of
// TranscriptionFailureCode; the history translates it.
export type FailedTranscriptionRow = {
  id: string;
  file_name: string;
  failure_code: string;
  created_at: string;
};

// Every failed transcription attempt of a meeting, newest first.
export async function loadFailedTranscriptions(
  supabase: Supabase,
  meetingId: string,
): Promise<FailedTranscriptionRow[]> {
  const failures = await supabase
    .from("failed_transcriptions")
    .select("id, file_name, failure_code, created_at")
    .eq("meeting_id", meetingId)
    .order("created_at", { ascending: false });

  if (failures.error) {
    throw new Error("Failed to load the failed transcriptions", { cause: failures.error });
  }

  return failures.data ?? [];
}

// The ids and titles of every task proposal of the given runs.
export async function loadRunTaskTitles(
  supabase: Supabase,
  runIds: string[],
): Promise<Map<string, string>> {
  if (runIds.length === 0) {
    return new Map();
  }

  const tasks = await supabase
    .from("task_proposals")
    .select("id, title")
    .in("analysis_run_id", runIds);

  if (tasks.error) {
    throw new Error("Failed to load the task proposals", { cause: tasks.error });
  }

  return new Map<string, string>((tasks.data ?? []).map((task) => [task.id, task.title]));
}
