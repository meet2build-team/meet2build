"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addMember,
  changeMemberRole,
  removeMember,
  type MemberResult,
  type ProjectMember,
  type ProjectRole,
} from "@/lib/members";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLE_LABELS: Record<ProjectRole, string> = {
  owner: "Собственик",
  member: "Член",
};

const SELECT_CLASS = "h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm";

type Props = {
  projectId: string;
  members: ProjectMember[];
  currentUserId: string;
};

// The members of a project with their role and join date (#69). Only an
// owner sees the controls for adding, changing and removing (FR-01).
export function ProjectMembers({ projectId, members, currentUserId }: Props) {
  const router = useRouter();
  const isOwner = members.some(
    (member) => member.user_id === currentUserId && member.role === "owner",
  );

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ProjectRole>("member");
  const [error, setError] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  async function apply(action: () => Promise<MemberResult>) {
    setError("");
    setIsBusy(true);
    const result = await action();
    setIsBusy(false);
    if (!result.ok) {
      setError(result.message);
      return false;
    }
    router.refresh();
    return true;
  }

  async function handleAdd() {
    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setError("Въведи валиден имейл.");
      return;
    }
    if (await apply(() => addMember(projectId, trimmedEmail, role))) {
      setEmail("");
      setRole("member");
    }
  }

  async function handleRemove(member: ProjectMember) {
    if (await apply(() => removeMember(projectId, member.user_id))) {
      setConfirmingId(null);
      // A user who removed themselves no longer sees the project.
      if (member.user_id === currentUserId) {
        router.push("/projects");
      }
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {isOwner && (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            handleAdd();
          }}
          className="flex flex-col gap-2"
        >
          <Label htmlFor="member-email">Добави член по имейл</Label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="member-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              disabled={isBusy}
            />
            <select
              aria-label="Роля на новия член"
              value={role}
              onChange={(event) => setRole(event.target.value as ProjectRole)}
              disabled={isBusy}
              className={SELECT_CLASS}
            >
              <option value="member">Член</option>
              <option value="owner">Собственик</option>
            </select>
            <Button type="submit" disabled={isBusy}>
              Добави
            </Button>
          </div>
        </form>
      )}

      {error !== "" && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <ul className="flex flex-col divide-y rounded-xl border">
        {members.map((member) => (
          <li
            key={member.user_id}
            className="flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 flex-col">
              <span className="truncate font-medium">
                {member.email}
                {member.user_id === currentUserId && " (ти)"}
              </span>
              <span className="text-xs text-muted-foreground">
                Член от{" "}
                {new Date(member.created_at).toLocaleDateString("bg-BG", {
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  timeZone: "Europe/Sofia",
                })}
              </span>
            </div>

            {isOwner ? (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={`Роля на ${member.email}`}
                  value={member.role}
                  onChange={(event) =>
                    apply(() =>
                      changeMemberRole(projectId, member.user_id, event.target.value as ProjectRole),
                    )
                  }
                  disabled={isBusy}
                  className={SELECT_CLASS}
                >
                  <option value="member">Член</option>
                  <option value="owner">Собственик</option>
                </select>
                {confirmingId === member.user_id ? (
                  <>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => handleRemove(member)}
                      disabled={isBusy}
                    >
                      Да, премахни
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setConfirmingId(null)}
                      disabled={isBusy}
                    >
                      Отказ
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmingId(member.user_id)}
                    disabled={isBusy}
                  >
                    Премахни
                  </Button>
                )}
              </div>
            ) : (
              <Badge variant={member.role === "owner" ? "default" : "secondary"}>
                {ROLE_LABELS[member.role]}
              </Badge>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
