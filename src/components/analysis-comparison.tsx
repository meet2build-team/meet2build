import Link from "next/link";
import { TaskProposalCard } from "@/components/task-proposal-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTime, modelLabel } from "@/lib/analysis";
import type { ProposalRow, RunRow } from "@/lib/analysis-data";
import { pairProposals } from "@/lib/proposal-similarity";

type Side = { run: RunRow; proposals: ProposalRow[] };

// Two runs of the same transcript version next to each other, one column per
// model (#71). Proposals both runs produced share a row; a proposal only one
// run produced is marked. On a narrow screen the columns stack.
export function AnalysisComparison({
  meetingId,
  left,
  right,
}: {
  meetingId: string;
  left: Side;
  right: Side;
}) {
  const pairs = pairProposals(left.proposals, right.proposals);
  const shared = pairs.filter((pair) => pair.left && pair.right).length;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Общи задачи: {shared} · само в {modelLabel(left.run.model)}: {left.proposals.length - shared}{" "}
        · само в {modelLabel(right.run.model)}: {right.proposals.length - shared}
      </p>

      <div className="grid gap-3 md:grid-cols-2">
        <RunHeader meetingId={meetingId} run={left.run} />
        <RunHeader meetingId={meetingId} run={right.run} />
      </div>

      {pairs.length === 0 ? (
        <p className="rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
          Нито един от двата модела не намери задачи.
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {pairs.map((pair, index) => (
            <li key={index} className="grid gap-3 md:grid-cols-2">
              <Cell proposal={pair.left} model={left.run.model} only={pair.right === null} />
              <Cell proposal={pair.right} model={right.run.model} only={pair.left === null} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunHeader({ meetingId, run }: { meetingId: string; run: RunRow }) {
  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-muted/40 p-4">
      <h2 className="text-lg font-semibold">{modelLabel(run.model)}</h2>
      <p className="text-sm text-muted-foreground">
        Версия {run.version_number} · {formatDateTime(run.created_at)} · {run.proposal_count}{" "}
        {run.proposal_count === 1 ? "задача" : "задачи"}
      </p>
      {run.summary && <p className="text-sm break-words">{run.summary}</p>}
      <Button asChild size="sm" className="self-start">
        <Link href={`/meetings/${meetingId}/tasks?run=${run.id}`}>
          Продължи с този анализ →
        </Link>
      </Button>
    </div>
  );
}

function Cell({
  proposal,
  model,
  only,
}: {
  proposal: ProposalRow | null;
  model: string;
  only: boolean;
}) {
  if (proposal === null) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
        {modelLabel(model)} не предложи такава задача.
      </div>
    );
  }

  return (
    <TaskProposalCard proposal={proposal}>
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline" className="md:hidden">
          {modelLabel(model)}
        </Badge>
        {only && <Badge variant="outline">само в {modelLabel(model)}</Badge>}
      </div>
    </TaskProposalCard>
  );
}
