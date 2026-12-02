import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { NewMeetingForm } from "@/components/new-meeting-form";
import { EmptyState, LoadingState, NotFoundState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { isUuid } from "@/lib/api/request";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Проект | Meet2Build",
};

type MeetingRow = {
  id: string;
  title: string;
  created_at: string;
};

// One project with its meetings, newest first (#27).
export default function ProjectPage({ params }: PageProps<"/projects/[projectId]">) {
  return (
    <Suspense fallback={<LoadingState />}>
      <Project params={params} />
    </Suspense>
  );
}

async function Project({ params }: Pick<PageProps<"/projects/[projectId]">, "params">) {
  // Supabase compares the token expiry with the current time, which Next.js
  // allows only at request time.
  await connection();
  const auth = await requireUser();
  if (auth === null) {
    redirect("/login");
  }

  const { projectId } = await params;
  if (!isUuid(projectId)) {
    return <ProjectNotFound />;
  }

  // RLS hides projects the user is not a member of, so a missing and an
  // inaccessible project both show the not-found state.
  const project = await auth.supabase
    .from("projects")
    .select("id, name")
    .eq("id", projectId)
    .maybeSingle();

  if (project.error) {
    throw new Error("Failed to load the project", { cause: project.error });
  }
  if (!project.data) {
    return <ProjectNotFound />;
  }

  const meetings = await auth.supabase
    .from("meetings")
    .select("id, title, created_at")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });

  if (meetings.error) {
    throw new Error("Failed to load the meetings", { cause: meetings.error });
  }

  const rows: MeetingRow[] = meetings.data ?? [];

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <Breadcrumbs items={[{ label: "Проекти", href: "/projects" }, { label: project.data.name }]} />
        <h1 className="text-2xl font-semibold break-words">{project.data.name}</h1>
      </div>

      <NewMeetingForm projectId={projectId} />

      {rows.length === 0 ? (
        <EmptyState
          title="Още няма срещи."
          description="Създай първата среща с полето по-горе."
        />
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border">
          {rows.map((meeting) => (
            <li key={meeting.id}>
              <Link
                href={`/meetings/${meeting.id}`}
                className="flex flex-col gap-1 p-4 transition-colors hover:bg-muted sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="font-medium break-words">{meeting.title}</span>
                <span className="text-xs text-muted-foreground">
                  {new Date(meeting.created_at).toLocaleDateString("bg-BG", {
                    day: "numeric",
                    month: "long",
                    year: "numeric",
                  })}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ProjectNotFound() {
  return (
    <NotFoundState
      title="Проектът не е намерен."
      description="Може да е изтрит или да не си член на него."
      action={
        <Button asChild variant="outline">
          <Link href="/projects">Към проектите</Link>
        </Button>
      }
    />
  );
}
