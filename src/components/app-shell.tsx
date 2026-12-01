import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { SignOutButton } from "@/components/sign-out-button";
import { requireUser } from "@/lib/auth";

// The page layout of every screen after sign-in (#67): a header with the
// Meet2Build name, the signed-in user and the sign-out button, then the
// screen itself. Each screen shows its project and meeting in breadcrumbs.
export function AppShell({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="border-b">
        <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between gap-4 px-4">
          <Link href="/projects" className="font-heading text-lg font-semibold">
            Meet2Build
          </Link>
          {/* The user comes from the session cookies, so it streams in after
              the rest of the header. */}
          <Suspense fallback={null}>
            <CurrentUser />
          </Suspense>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">{children}</main>
    </>
  );
}

async function CurrentUser() {
  // Supabase compares the token expiry with the current time, which Next.js
  // allows only at request time, so the user is read per request.
  await connection();
  const auth = await requireUser();
  if (auth === null) {
    return null;
  }

  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="hidden truncate text-sm text-muted-foreground sm:block">
        {auth.user.email}
      </span>
      <SignOutButton />
    </div>
  );
}