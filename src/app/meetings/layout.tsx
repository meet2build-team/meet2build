import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";

// Every screen under /meetings shows the shared header (#67).
export default function MeetingsLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
