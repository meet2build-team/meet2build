import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

// The loading, empty, error and not-found states that every screen shows
// the same way (#67). They keep no state of their own, so server and client
// components can both use them.

type StateProps = {
  title: string;
  description?: string;
  // A button or a link under the text, for example "Опитай пак".
  action?: ReactNode;
};

export function LoadingState({ label = "Зареждане..." }: { label?: string }) {
  return (
    <div role="status" className="flex w-full flex-col gap-3 py-6">
      <span className="sr-only">{label}</span>
      <Skeleton className="h-6 w-1/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-2/3" />
    </div>
  );
}

export function EmptyState(props: StateProps) {
  return <StateMessage {...props} />;
}

export function NotFoundState({
  title = "Не е намерено.",
  description = "Може да е изтрито или да нямаш достъп до него.",
  action,
}: Partial<StateProps>) {
  return <StateMessage title={title} description={description} action={action} />;
}

export function ErrorState({
  title = "Нещо се обърка.",
  description = "Опитай пак след малко.",
  action,
}: Partial<StateProps>) {
  return (
    <StateMessage title={title} description={description} action={action} isError />
  );
}

function StateMessage({
  title,
  description,
  action,
  isError = false,
}: StateProps & { isError?: boolean }) {
  return (
    <div
      role={isError ? "alert" : undefined}
      className={cn(
        "flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center",
        isError && "border-destructive/30 bg-destructive/5",
      )}
    >
      <p className={cn("font-medium", isError && "text-destructive")}>{title}</p>
      {description && (
        <p className="max-w-sm text-sm text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}