// lib/testAccount.ts
// ─────────────────────────────────────────────────────────────────────────────
// The test account (@testacc) is for us and Apple's App Review team to try
// things out. Whatever it posts or logs shows up in other people's feeds for
// 15 minutes (enough for a reviewer to see that posting works), then it's
// hidden for everyone except the test account itself. (Linear FIT-71)
// ─────────────────────────────────────────────────────────────────────────────

export const TEST_ACCOUNT_USERNAMES = new Set(["testacc"]);
export const TEST_ACCOUNT_VISIBLE_MS = 15 * 60 * 1000;

const usernameOf = (row: any): string =>
  String(row?.users?.username ?? row?.user?.username ?? row?.username ?? "").toLowerCase().trim();

/** True when this row is test-account content older than 15 minutes that `viewerId` shouldn't see. */
export function isHiddenTestContent(row: any, viewerId?: string | null, now: number = Date.now()): boolean {
  if (!TEST_ACCOUNT_USERNAMES.has(usernameOf(row))) return false;
  const ownerId = row?.user_id ?? row?.users?.id;
  if (viewerId && ownerId && ownerId === viewerId) return false; // the test account sees its own stuff
  const ts = new Date(row?.created_at || row?.logged_at || 0).getTime();
  return !ts || now - ts > TEST_ACCOUNT_VISIBLE_MS;
}

/** Drop hidden test-account rows from a list of posts / activity logs. */
export function withoutStaleTestContent<T>(rows: T[] | null | undefined, viewerId?: string | null): T[] {
  return (rows || []).filter(r => !isHiddenTestContent(r, viewerId));
}
