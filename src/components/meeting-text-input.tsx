"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api-client";
import { translateApiError } from "@/lib/error-messages";
import {
  MAX_FILE_BYTES,
  MAX_FILE_NAME_LENGTH,
  uploadMeetingFile,
  type UploadStep,
} from "@/lib/meeting-files";

// Same limit as the transcript API and the TXT import.
const MAX_TEXT_LENGTH = 500_000;

const CONFLICT_ERROR = "Transcript version conflict";

type Props = {
  meetingId: string;
  latestVersionId: string | null;
};

// Typed or pasted text, saved directly as a transcript version without
// segments (#68). FR-02: typed text is used as it is, without transcription.
export function MeetingTextInput({ meetingId, latestVersionId }: Props) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [hasConflict, setHasConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  async function handleSave() {
    const problem = checkText(text);
    if (problem !== null) {
      setError(problem);
      return;
    }

    setError("");
    setHasConflict(false);
    setIsSaving(true);
    const result = await apiFetch(`/api/meetings/${meetingId}/transcripts`, {
      method: "POST",
      body: { full_text: text, segments: [], expected_version_id: latestVersionId },
    });
    setIsSaving(false);

    // On a failure the text stays in the field.
    if (!result.ok) {
      if (result.error === CONFLICT_ERROR) {
        setHasConflict(true);
      } else {
        setError(translateApiError(result.error));
      }
      return;
    }

    setText("");
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="meeting-text">Текст на срещата</Label>
        <Textarea
          id="meeting-text"
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Напиши или постави текста на срещата тук."
          className="min-h-40"
        />
        <p className="text-sm text-muted-foreground">
          {text.length.toLocaleString("bg-BG")} от 500 000 знака
        </p>
      </div>
      <Feedback error={error} hasConflict={hasConflict} />
      <Button className="self-start" onClick={handleSave} disabled={isSaving}>
        {isSaving ? "Записване..." : "Запази текста"}
      </Button>
    </div>
  );
}

const IMPORT_STEPS: Record<UploadStep | "import", string> = {
  register: "Регистриране на файла...",
  upload: "Качване на файла...",
  confirm: "Потвърждаване на качването...",
  import: "Записване на текста...",
};

// A TXT file: checked and read in the browser, stored with the meeting
// through the three upload steps of #28 and then saved as a transcript
// version by POST /api/meetings/[meetingId]/transcripts/import (#68).
export function TxtFileInput({ meetingId, latestVersionId }: Props) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const [error, setError] = useState("");
  const [hasConflict, setHasConflict] = useState(false);
  const [step, setStep] = useState<UploadStep | "import" | null>(null);

  async function handleFileChange(selected: File | null) {
    setFile(null);
    setError("");
    setHasConflict(false);
    if (selected === null) return;

    if (!selected.name.toLowerCase().endsWith(".txt")) {
      setError("Този файл не се поддържа. Избери файл с разширение .txt.");
      return;
    }
    if (selected.size > MAX_FILE_BYTES) {
      setError("Файлът е над 50 MiB и не може да се качи.");
      return;
    }
    if (selected.name.length > MAX_FILE_NAME_LENGTH) {
      setError("Името на файла е твърде дълго: най-много 255 знака.");
      return;
    }

    const problem = checkText(await selected.text());
    if (problem !== null) {
      setError(problem);
      return;
    }
    setFile(selected);
  }

  async function handleImport() {
    if (file === null) return;
    setError("");
    setHasConflict(false);

    const upload = await uploadMeetingFile(meetingId, file, "txt", setStep);
    if (!upload.ok) {
      setStep(null);
      setError(upload.message);
      return;
    }

    setStep("import");
    const result = await apiFetch(`/api/meetings/${meetingId}/transcripts/import`, {
      method: "POST",
      body: { file_id: upload.fileId, expected_version_id: latestVersionId },
    });
    setStep(null);

    if (!result.ok) {
      if (result.error === CONFLICT_ERROR) {
        setHasConflict(true);
      } else {
        setError(translateApiError(result.error));
      }
      return;
    }

    setFile(null);
    setInputKey(inputKey + 1);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="meeting-txt">TXT файл (до 500 000 знака)</Label>
        <Input
          key={inputKey}
          id="meeting-txt"
          type="file"
          accept=".txt,text/plain"
          disabled={step !== null}
          onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
        />
      </div>
      {step !== null && (
        <p role="status" className="text-sm text-muted-foreground">
          {IMPORT_STEPS[step]}
        </p>
      )}
      <Feedback error={error} hasConflict={hasConflict} />
      {file !== null && (
        <Button className="self-start" onClick={handleImport} disabled={step !== null}>
          {step !== null ? "Записване..." : "Запиши текста от файла"}
        </Button>
      )}
    </div>
  );
}

function Feedback({ error, hasConflict }: { error: string; hasConflict: boolean }) {
  const router = useRouter();

  return (
    <>
      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {hasConflict && (
        <div className="flex flex-col gap-2">
          <Alert variant="destructive">
            <AlertDescription>
              Междувременно е записана по-нова версия, затова текстът не е записан.
              Той остава тук. Зареди новата версия и опитай пак.
            </AlertDescription>
          </Alert>
          <Button variant="outline" className="self-start" onClick={() => router.refresh()}>
            Зареди новата версия
          </Button>
        </div>
      )}
    </>
  );
}

// Returns the reason the text cannot be saved, or null.
function checkText(text: string) {
  if (text.trim() === "") return "Текстът е празен.";
  if (text.length > MAX_TEXT_LENGTH) return "Текстът е твърде дълъг: най-много 500 000 знака.";
  return null;
}
