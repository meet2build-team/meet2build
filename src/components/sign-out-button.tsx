"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

export function SignOutButton() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);

  async function handleClick() {
    setError("");
    setIsSending(true);

    try {
      const response = await fetch("/api/auth/sign-out", { method: "POST" });
      if (response.ok) {
        router.push("/login");
        router.refresh();
        return;
      }
      setError("Неуспешен изход. Опитай пак.");
    } catch {
      setError("Няма връзка със сървъра. Опитай пак.");
    }

    setIsSending(false);
  }

  return (
    <div className="flex items-center gap-3">
      {error !== "" && (
        <span role="alert" className="text-sm text-destructive">
          {error}
        </span>
      )}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleClick}
        disabled={isSending}
      >
        {isSending ? "Излизане..." : "Изход"}
      </Button>
    </div>
  );
}