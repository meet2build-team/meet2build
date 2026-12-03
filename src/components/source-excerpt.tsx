import { Badge } from "@/components/ui/badge";
import type { Excerpt } from "@/lib/excerpt";

// The part of the transcript a task proposal came from (#70), shown with a
// little text around it. The analysis screen, the comparison (#71) and the
// task review (#72) all use it. It keeps no state, so server and client
// components can both render it.

export function SourceExcerpt({ excerpt }: { excerpt: Excerpt | null }) {
  if (excerpt === null) {
    return (
      <div className="flex flex-col gap-1 rounded-md border border-dashed border-amber-500/60 bg-amber-50 px-3 py-2 text-sm dark:bg-amber-950/30">
        <Badge
          variant="outline"
          className="self-start border-amber-600 text-amber-700 dark:text-amber-400"
        >
          Непотвърдена
        </Badge>
        <p className="text-muted-foreground">
          Анализът не намери откъса в текста. Провери задачата сам, преди да я одобриш.
        </p>
      </div>
    );
  }

  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="text-xs font-medium text-muted-foreground">Откъс от текста</figcaption>
      <blockquote className="rounded-md border-l-4 border-primary/40 bg-muted/50 px-3 py-2 text-sm break-words whitespace-pre-wrap">
        {excerpt.cutBefore && "…"}
        {excerpt.before}
        <mark className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-800">
          {excerpt.quote}
        </mark>
        {excerpt.after}
        {excerpt.cutAfter && "…"}
      </blockquote>
    </figure>
  );
}
