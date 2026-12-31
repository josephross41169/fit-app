// ── lib/blocks.ts ───────────────────────────────────────────────────────────
// Lightweight helper for client-side block filtering.
//
// Blocked people are removed from every response in lib/mobileFetchShim.ts, so
// screens don't need their own filter. These helpers are for the few places
// that want the list itself.

import "./supabase"; // installs the fetch layer that owns the block list
import { getBlockedIds } from "./mobileFetchShim";
import { invalidatePrefix } from "./queryCache";

/**
 * Everyone in a block with the current user, either direction, for O(1)
 * filtering. Lists loaded from the network are already filtered in
 * lib/mobileFetchShim.ts; use this for anything built another way.
 */
export async function loadBlockedUsers(_userId: string): Promise<Set<string>> {
  return getBlockedIds();
}

/** Call after a block or unblock so screens don't reuse saved results. */
export function clearBlockCache(): void {
  invalidatePrefix("");
}

/**
 * Given an array of items that each have a `user_id` (or a function to
 * extract one), return only items not involving a blocked user. Generic
 * so it works for posts, messages, comments — anything with a user FK.
 */
export function filterBlocked<T>(
  items: T[],
  blockSet: Set<string>,
  getUserId: (item: T) => string | undefined | null
): T[] {
  if (blockSet.size === 0) return items;
  return items.filter(item => {
    const uid = getUserId(item);
    if (!uid) return true; // items with no user (system messages) stay
    return !blockSet.has(uid);
  });
}
