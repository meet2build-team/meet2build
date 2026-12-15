"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { checkCredentials } from "@/lib/credentials";
import { translateApiError } from "@/lib/error-messages";

export function LoginForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [isSending, setIsSending] = useState(false);

  async function handleSubmit() {
    const trimmedEmail = email.trim();
    const problem = checkCredentials(trimmedEmail, password);
    if (problem) {
      setError(problem);
      return;
    }

    setError("");
    setIsSending(true);

    try {
      const response = await fetch("/api/auth/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail, password }),
      });

      if (response.ok) {
        router.push("/projects");
        return;
      }

      const body = await response.json().catch(() => null);
      setError(translateApiError(body?.error));
    } catch {
      setError("Няма връзка със сървъра. Опитай пак.");
    }

    setIsSending(false);
  }

  return (
    // method="post": if JavaScript has not run (disabled, still loading or
    // failed), the browser's own submission must not put the email and
    // password in the URL, as it does with the default GET.
    <form
      method="post"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        handleSubmit();
      }}
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col gap-2">
        <Label htmlFor="login-email">Имейл</Label>
        <Input
          id="login-email"
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="name@example.com"
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="login-password">Парола</Label>
        <Input
          id="login-password"
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>

      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <Button type="submit" size="lg" disabled={isSending} className="mt-2 w-full">
        {isSending ? "Влизане..." : "Влез"}
      </Button>
    </form>
  );
}