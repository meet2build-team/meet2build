import { createClient } from "@/lib/supabase/client";

export type ProjectRole = "owner" | "member";

export type ProjectMember = {
  user_id: string;
  email: string;
  role: ProjectRole;
  created_at: string;
};

export type MemberResult = { ok: true } | { ok: false; message: string };

// Membership changes call the database functions directly (#69). They check
// the owner role themselves and refuse to remove or demote the last owner,
// so the screen needs no API route. If the API from #21 is built, only this
// file changes.
export function addMember(projectId: string, email: string, role: ProjectRole) {
  return run("add_project_member", { p_project_id: projectId, p_email: email, p_role: role });
}

export function changeMemberRole(projectId: string, userId: string, role: ProjectRole) {
  return run("update_project_member_role", {
    p_project_id: projectId,
    p_user_id: userId,
    p_role: role,
  });
}

export function removeMember(projectId: string, userId: string) {
  return run("remove_project_member", { p_project_id: projectId, p_user_id: userId });
}

async function run(name: string, args: Record<string, string>): Promise<MemberResult> {
  try {
    const { error } = await createClient().rpc(name, args);
    if (error) {
      return { ok: false, message: MESSAGES.get(error.message) ?? DEFAULT_MESSAGE };
    }
    return { ok: true };
  } catch {
    return { ok: false, message: "Няма връзка със сървъра. Опитай пак." };
  }
}

const DEFAULT_MESSAGE = "Промяната не беше записана. Опитай пак.";

// The messages of the membership database functions.
const MESSAGES = new Map<string, string>([
  ["Project owner role required", "Само собственикът на проекта може да управлява членовете."],
  ["Project not found", "Проектът не е намерен."],
  ["User not found", "Няма регистриран потребител с този имейл."],
  ["User is already a project member", "Този потребител вече е член на проекта."],
  ["Email matches more than one user", "Имейлът съвпада с повече от един потребител."],
  ["Project member not found", "Този човек вече не е член на проекта. Презареди страницата."],
  [
    "Project must have at least one owner",
    "Проектът трябва да има поне един собственик. Първо направи друг член собственик.",
  ],
  ["Invalid email address", "Имейлът не е валиден."],
  ["Invalid project role", "Невалидна роля."],
]);
