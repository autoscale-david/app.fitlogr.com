export const DEBUG_USER_EMAILS: ReadonlySet<string> = new Set(["davidzhiliwu@gmail.com"]);

/** Returns true only for explicitly allowlisted debug accounts. */
export function isDebugUserEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return DEBUG_USER_EMAILS.has(email.trim().toLowerCase());
}
