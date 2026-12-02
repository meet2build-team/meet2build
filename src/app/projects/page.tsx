import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { NewProjectForm } from "@/components/new-project-form";
import { EmptyState, LoadingState } from "@/components/states";
import { Badge } from "@/components/ui/badge";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = {
  title: "Проекти | Meet2Build",
};

type ProjectRow = {
  id: string;
  name: string;
  created_at: string;
  project_members: { role: "owner" | "member" }[];
};

// Lists the projects of the signed-in user, newest first (#26).
export default function ProjectsPage() {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Проекти</h1>
        <p className="text-sm text-muted-foreground">
          Всеки проект събира срещите на един екип.
        </p>
      </div>
      <Suspense fallback={<LoadingState />}>
        <Projects />
      </Suspense>
    </div>
  );
}

async function Projects() {
  // Supabase compares the token expiry with the current time, which Next.js
  // allows only at request time.
  await connection();
  const auth = await requireUser();
  if (auth === null) {
    redirect("/login");
  }

  // RLS returns only the projects where the user is a member; the join keeps
  // only the user's own membership row (the same query as GET /api/projects).
  const { data, error } = await auth.supabase
    .from("projects")
    .select("id, name, created_at, project_members!inner(role)")
    .eq("project_members.user_id", auth.user.id)
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error("Failed to load projects", { cause: error });
  }

  const projects: ProjectRow[] = data ?? [];

  return (
    <>
      <NewProjectForm />
      {projects.length === 0 ? (
        <EmptyState
          title="Още нямаш проекти."
          description="Създай първия си проект с полето по-горе."
        />
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {projects.map((project) => {
            const isOwner = project.project_members[0]?.role === "owner";
            return (
              <li key={project.id}>
                <Link
                  href={`/projects/${project.id}`}
                  className="flex h-full flex-col gap-2 rounded-xl border p-4 transition-colors hover:bg-muted"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium break-words">{project.name}</span>
                    <Badge variant={isOwner ? "default" : "secondary"}>
                      {isOwner ? "Собственик" : "Член"}
                    </Badge>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    Създаден на{" "}
                    {new Date(project.created_at).toLocaleDateString("bg-BG", {
                      day: "numeric",
                      month: "long",
                      year: "numeric",
                    })}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}