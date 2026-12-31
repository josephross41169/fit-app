// ── lib/blockFilter.ts ──────────────────────────────────────────────────────
// Removes blocked people from any data the app loads.
//
// Used in two places so no screen has to remember to do it:
//   • lib/mobileFetchShim.ts — every request the app/website makes
//   • app/api/db/route.ts    — every response our API sends
//
// "Blocked" always means either direction: people you blocked and people who
// blocked you. Pure functions, no imports — safe on client and server.

const OWNER_KEYS = [
  "user_id", "author_id", "sender_id", "from_user_id", "commenter_id",
  "follower_id", "following_id", "actor_id", "subject_id",
  "inviter_id", "invitee_id", "challenger_id",
  "user_a_id", "user_b_id",
];
const PERSON_KEYS = [
  "user", "users", "author", "sender", "from_user", "commenter", "actor",
  "otherUser", "opponent", "partner", "follower", "following", "member", "profile",
];

/** True when a row is by, about, or is itself a blocked person. */
export function isFromBlocked(row: any, blocked: Set<string>): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  if (typeof row.id === "string" && blocked.has(row.id)) return true;
  for (const k of OWNER_KEYS) {
    if (typeof row[k] === "string" && blocked.has(row[k])) return true;
  }
  for (const k of PERSON_KEYS) {
    const p = row[k];
    if (p && typeof p === "object" && !Array.isArray(p) && typeof p.id === "string" && blocked.has(p.id)) return true;
  }
  return false;
}

/** Copy of `data` with blocked people's rows (and tags) taken out of every list. */
export function pruneBlocked<T>(data: T, blocked: Set<string>): T {
  if (!blocked.size || !data || typeof data !== "object") return data;
  if (Array.isArray(data)) {
    return data
      .filter((x) => (typeof x === "string" ? !blocked.has(x) : !isFromBlocked(x, blocked)))
      .map((x) => pruneBlocked(x, blocked)) as any;
  }
  const out: any = {};
  for (const [k, v] of Object.entries(data as any)) out[k] = pruneBlocked(v, blocked);
  return out;
}

/** The signed-in user's id from a Supabase access token (not verified). */
export function userIdFromToken(token: string | null | undefined): string | null {
  try {
    const part = String(token || "").split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const sub = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4))).sub;
    return typeof sub === "string" ? sub : null;
  } catch { return null; }
}
