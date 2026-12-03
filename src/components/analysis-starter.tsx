"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ANALYSIS_MODELS, startAnalysis } from "@/lib/analysis";

type Props = {
  meetingId: string;
  // Newest first, so the latest version is picked by default.
  versions: { id: string; version_number: number }[];
};

// Picks a transcript version and a language model and starts the analysis
// (#70). The same version can be analysed again with the other model, so
// the two runs can be compared (#71).
export function AnalysisStarter({ meetingId, versions }: Props) {
  const router = useRouter();
  const [versionId, setVersionId] = useState(versions[0]?.id ?? "");
  const [model, setModel] = useState<string>(ANALYSIS_MODELS[0].id);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [notAvailable, setNotAvailable] = useState(false);

  const isRunning = startedAt !== null;

  // Counts the seconds while the analysis runs, so the user sees it works.
  useEffect(() => {
    if (startedAt === null) {
      return;
    }
    const timer = setInterval(() => {
      setSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  async function handleStart() {
    setError("");
    setNotAvailable(false);
    setSeconds(0);
    setStartedAt(Date.now());
    const result = await startAnalysis(meetingId, versionId, model);
    setStartedAt(null);

    if (!result.ok) {
      setError(result.message);
      setNotAvailable(result.notAvailable);
      return;
    }

    // Opens the new run; the server component reads its result.
    router.push(`/meetings/${meetingId}/analysis?run=${result.run.id}`);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="analysis-version">Версия на текста</Label>
          <select
            id="analysis-version"
            value={versionId}
            onChange={(event) => setVersionId(event.target.value)}
            disabled={isRunning}
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
          >
            {versions.map((version, index) => (
              <option key={version.id} value={version.id}>
                {`Версия ${version.version_number}${index === 0 ? " (последна)" : ""}`}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="analysis-model">Езиков модел</Label>
          <select
            id="analysis-model"
            value={model}
            onChange={(event) => setModel(event.target.value)}
            disabled={isRunning}
            className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm"
          >
            {ANALYSIS_MODELS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <Button onClick={handleStart} disabled={isRunning || versionId === ""}>
          {isRunning ? "Анализиране..." : "Анализирай"}
        </Button>
      </div>

      {isRunning && (
        <p role="status" className="text-sm text-muted-foreground">
          Анализът тече от {seconds} с. Не затваряй страницата.
        </p>
      )}
      {error !== "" && (
        <Alert variant={notAvailable ? "default" : "destructive"}>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
