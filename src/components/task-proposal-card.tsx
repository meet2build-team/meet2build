import type { ReactNode } from "react";
import { SourceExcerpt } from "@/components/source-excerpt";
import { Badge } from "@/components/ui/badge";
import { REVIEW_STATUS_LABELS, formatDueDate } from "@/lib/analysis";
import type { ProposalRow } from "@/lib/analysis-data";

// One task proposal, read-only: title, review state, description, assignee,
// due date and the source excerpts (#70, #62). The comparison (#71) shows the same
// card in each column.
export function TaskProposalCard({
  proposal,
  children,
}: {
  proposal: ProposalRow;
  // Extra marks or buttons under the card, for example "само в този модел".
  children?: ReactNode;
}) {
  return (
    <article className="flex flex-col gap-3 rounded-xl border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-medium break-words">{proposal.title}</h3>
        <Badge variant={proposal.review_status === "approved" ? "default" : "secondary"}>
          {REVIEW_STATUS_LABELS[proposal.review_status] ?? proposal.review_status}
        </Badge>
      </div>
      {proposal.description && (
        <p className="text-sm break-words whitespace-pre-wrap">{proposal.description}</p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Отговорник</dt>
        <dd className="break-words">{proposal.assignee || "не е посочен"}</dd>
        <dt className="text-muted-foreground">Срок</dt>
        <dd>{proposal.due_date ? formatDueDate(proposal.due_date) : "без срок"}</dd>
      </dl>
      <SourceExcerpt passages={proposal.passages} />
      {children}
    </article>
  );
}
