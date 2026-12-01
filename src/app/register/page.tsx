import type { Metadata } from "next";
import Link from "next/link";
import { RegisterForm } from "@/components/auth/register-form";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Регистрация | Meet2Build",
};

export default function RegisterPage() {
  return (
    <main className="flex flex-1 items-center justify-center bg-muted px-4 py-12">
      <Card className="w-full max-w-sm [--card-spacing:--spacing(6)]">
        <CardHeader>
          <CardTitle className="text-xl">Регистрация</CardTitle>
          <CardDescription>Създай профил в Meet2Build</CardDescription>
        </CardHeader>
        <CardContent>
          <RegisterForm />
        </CardContent>
        <CardFooter className="justify-center gap-1 text-muted-foreground">
          Вече имаш профил?
          <Link href="/login" className="font-medium text-foreground underline underline-offset-4">
            Влез
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
