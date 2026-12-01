"use client";

import { useEffect } from "react";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";

// Shown when a screen fails to load, for example when the database cannot
// be reached. retry() loads the screen again.
export default function ErrorPage({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">
        <ErrorState
          description="Страницата не успя да се зареди. Опитай пак след малко."
          action={
            <Button variant="outline" onClick={() => retry()}>
              Опитай пак
            </Button>
          }
        />
      </div>
    </main>
  );
}