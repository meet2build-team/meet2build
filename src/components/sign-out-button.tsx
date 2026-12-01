"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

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
        <span role="alert" className="text-sm text-red-600">
          {error}
        </span>
      )}
      <button
        type="button"
        onClick={handleClick}
        disabled={isSending}
        className="rounded-lg border border-foreground/20 px-3 py-1.5 text-sm font-medium transition hover:bg-foreground/5 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isSending ? "Излизане..." : "Изход"}
      </button>
    </div>
  );
}
