import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ErrorState, LoadingState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { requireUser } from "@/lib/auth";

// "/" has no screen of its own: it sends signed-in users to their projects
// and everyone else to the login screen. /auth/confirm sends invalid or
// expired confirmation links here with ?error=confirmation_failed.
export default function HomePage({ searchParams }: PageProps<"/">) {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">
        <Suspense fallback={<LoadingState />}>
          <Home searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function Home({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const { error } = await searchParams;

  if (error === "confirmation_failed") {
    return (
      <ErrorState
        title="Линкът за потвърждение не проработи."
        description="Може да е изтекъл или вече да е използван. Опитай да влезеш, а ако не става, регистрирай се отново."
        action={
          <Button asChild>
            <Link href="/login">Към входа</Link>
          </Button>
        }
      />
    );
  }

  const auth = await requireUser();
  redirect(auth === null ? "/login" : "/projects");
}