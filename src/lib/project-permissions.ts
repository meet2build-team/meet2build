export function isProjectOwner(userId: string, ownerId: string): boolean {
  return userId === ownerId
}