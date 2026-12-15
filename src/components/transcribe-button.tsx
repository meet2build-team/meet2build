"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";

const LANGUAGES = [
  { value: "bg", label: "Български" },
  { value: "en", label: "Английски" },
  { value: "auto", label: "Да се познае сам" },
];

type Props = {
  meetingId: string;
  fileId: string;
  latestVersionId: string | null;
};

// Starts the transcription of an uploaded audio file (#29). The request can
// take up to three minutes; on a failure the uploaded file is kept, so the
// user can try again without uploading it again. The page is refreshed after
// a failure too, so the processing history shows it (FR-08); this button
// stays mounted, so its error message stays.
export function TranscribeButton({ meetingId, fileId, latestVersionId }: Props) {
  const router = useRouter();
  const languageId = useId();
  const [language, setLanguage] = useState("bg");
  const [error, setError] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [isDone, setIsDone] = useState(false);

  async function handleClick() {
    setError("");
    setIsDone(false);
    setIsRunning(true);
    const result = await apiFetch(`/api/meetings/${meetingId}/transcriptions`, {
      method: "POST",
      body: {
        fileId,
        expectedVersionId: latestVersionId,
        language: language === "auto" ? undefined : language,
      },
    });
    setIsRunning(false);

    if (!result.ok) {
      setError(translateApiError(result.error));
      router.refresh();
      return;
    }

    setIsDone(true);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={languageId}>Език на записа</Label>
          <select
            id={languageId}
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            disabled={isRunning}
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
          >
            {LANGUAGES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <Button onClick={handleClick} disabled={isRunning}>
          {isRunning ? "Транскрибиране..." : "Пусни транскрипция"}
        </Button>
      </div>

      {isRunning && (
        <p role="status" className="text-sm text-muted-foreground">
          Транскрипцията тече. Може да отнеме до 3 минути, не затваряй страницата.
        </p>
      )}
      {isDone && (
        <p role="status" className="text-sm text-muted-foreground">
          Готово. Текстът е записан като нова версия по-долу.
        </p>
      )}
      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
