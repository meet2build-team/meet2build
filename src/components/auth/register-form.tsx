"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { checkCredentials } from "@/lib/credentials";
import { translateApiError } from "@/lib/error-messages";

export function RegisterForm() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isSending, setIsSending] = useState(false);

  async function handleSubmit() {
    const trimmedEmail = email.trim();
    const problem = checkCredentials(trimmedEmail, password);
    if (problem) {
      setError(problem);
      return;
    }

    setError("");
    setNotice("");
    setIsSending(true);

    try {
      const response = await fetch("/api/auth/sign-up", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: trimmedEmail, password }),
      });

      if (response.status === 202) {
        // When email confirmation is off, the user is already signed in.
        const me = await fetch("/api/me");
        if (me.ok) {
          router.push("/projects");
          return;
        }
        setNotice("Ако имейлът е нов, ще получиш писмо с линк за потвърждение. Отвори го, за да влезеш. Ако не го виждаш, провери папка „Спам“.");
      } else {
        const body = await response.json().catch(() => null);
        setError(translateApiError(body?.error));
      }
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
        <Label htmlFor="register-email">Имейл</Label>
        <Input
          id="register-email"
          type="email"
          name="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="name@example.com"
        />
      </div>
      <div className="flex flex-col gap-2">
        <Label htmlFor="register-password">Парола</Label>
        <Input
          id="register-password"
          type="password"
          name="password"
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </div>

      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {notice !== "" && (
        <Alert role="status">
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}

      <Button type="submit" size="lg" disabled={isSending} className="mt-2 w-full">
        {isSending ? "Регистриране..." : "Регистрирай се"}
      </Button>
    </form>
  );
}