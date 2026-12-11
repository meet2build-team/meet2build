import { Badge } from "@/components/ui/badge";
import type { Passage } from "@/lib/excerpt";

// The part of the transcript a task proposal came from (#70), shown with a
// little text around it. The analysis screen, the comparison (#71) and the
// task review (#72) all use it. It keeps no state, so server and client
// components can both render it.

export function SourceExcerpt({ passages }: { passages: Passage[] }) {
  if (passages.length === 0) {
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

  const quoteCount = passages.reduce(
    (count, passage) => count + passage.parts.filter((part) => part.quote).length,
    0,
  );

  return (
    <figure className="flex flex-col gap-1">
      <figcaption className="text-xs font-medium text-muted-foreground">
        {quoteCount === 1 ? "Откъс от текста" : `Откъси от текста (${quoteCount})`}
      </figcaption>
      {passages.map((passage, index) => (
        <blockquote
          key={index}
          className="rounded-md border-l-4 border-primary/40 bg-muted/50 px-3 py-2 text-sm break-words whitespace-pre-wrap"
        >
          {passage.cutBefore && "…"}
          {passage.parts.map((part, partIndex) =>
            part.quote ? (
              <mark
                key={partIndex}
                className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-800"
              >
                {part.text}
              </mark>
            ) : (
              part.text
            ),
          )}
          {passage.cutAfter && "…"}
        </blockquote>
      ))}
    </figure>
  );
}
