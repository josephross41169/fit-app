// Where tapping a user's name/avatar should go. Never falls back to your own
// /profile — if we only know someone's user id, /profile/<id> resolves it.
const PLACEHOLDERS = new Set(["", "user", "you", "undefined", "null", "?"]);
export function profileHref(username?: string | null, userId?: string | null): string | null {
  const u = (username || "").trim().replace(/^@/, "");
  if (u && !PLACEHOLDERS.has(u.toLowerCase())) return `/profile/${encodeURIComponent(u)}`;
  if (userId) return `/profile/${encodeURIComponent(userId)}`;
  return null;
}
export const looksLikeUserId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
