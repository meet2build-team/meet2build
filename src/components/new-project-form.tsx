"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";

// Same limit as POST /api/projects.
const MAX_NAME_LENGTH = 255;

// Creates a project through POST /api/projects and refreshes the list (#26).
export function NewProjectForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);

  async function handleSubmit() {
    const trimmedName = name.trim();
    if (trimmedName === "") {
      setError("Въведи име на проекта.");
      return;
    }

    setError("");
    setIsSending(true);
    const result = await apiFetch("/api/projects", {
      method: "POST",
      body: { name: trimmedName },
    });
    setIsSending(false);

    if (!result.ok) {
      setError(translateApiError(result.error));
      return;
    }

    setName("");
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
      <Label htmlFor="project-name">Нов проект</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id="project-name"
          name="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={MAX_NAME_LENGTH}
          placeholder="Например: Ремонт на офиса"
          aria-invalid={error !== ""}
          aria-describedby={error !== "" ? "project-name-error" : undefined}
        />
        <Button type="submit" disabled={isSending}>
          {isSending ? "Създаване..." : "Създай проект"}
        </Button>
      </div>
      {error !== "" && (
        <p id="project-name-error" role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}