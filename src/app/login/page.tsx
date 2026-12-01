import type { Metadata } from "next";
import Link from "next/link";
import { LoginForm } from "@/components/auth/login-form";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Вход | Meet2Build",
};

export default function LoginPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-muted px-4 py-12">
      <Card className="w-full max-w-sm [--card-spacing:--spacing(6)]">
        <CardHeader>
          <CardTitle className="text-xl">Вход</CardTitle>
          <CardDescription>Влез в профила си в Meet2Build</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm />
        </CardContent>
        <CardFooter className="justify-center gap-1 text-muted-foreground">
          Нямаш профил?
          <Link href="/register" className="font-medium text-foreground underline underline-offset-4">
            Регистрирай се
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}