"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";

// Same limit as POST /api/projects/[projectId]/meetings.
const MAX_TITLE_LENGTH = 255;

// Creates a meeting in the project and refreshes the list (#27).
export function NewMeetingForm({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);

  async function handleSubmit() {
    const trimmedTitle = title.trim();
    if (trimmedTitle === "") {
      setError("Въведи заглавие на срещата.");
      return;
    }

    setError("");
    setIsSending(true);
    const result = await apiFetch(`/api/projects/${projectId}/meetings`, {
      method: "POST",
      body: { title: trimmedTitle },
    });
    setIsSending(false);

    if (!result.ok) {
      setError(translateApiError(result.error));
      return;
    }

    setTitle("");
    router.refresh();
  }

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
      className="flex flex-col gap-2"
    >
      <Label htmlFor="meeting-title">Нова среща</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="meeting-title"
          name="title"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          maxLength={MAX_TITLE_LENGTH}
          placeholder="Например: Седмична среща на екипа"
          aria-invalid={error !== ""}
          aria-describedby={error !== "" ? "meeting-title-error" : undefined}
        />
        <Button type="submit" disabled={isSending}>
          {isSending ? "Създаване..." : "Създай среща"}
        </Button>
      </div>
      {error !== "" && (
        <p id="meeting-title-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
