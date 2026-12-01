import Link from "next/link";
import { NotFoundState } from "@/components/states";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">
        <NotFoundState
          title="Страницата не е намерена."
          description="Адресът е грешен или страницата вече не съществува."
          action={
            <Button asChild variant="outline">
              <Link href="/">Към началото</Link>
            </Button>
          }
        />
      </div>
    </main>
  );
}