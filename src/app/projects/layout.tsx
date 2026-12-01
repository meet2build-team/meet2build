import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";

// Every screen under /projects shows the shared header (#67).
export default function ProjectsLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}