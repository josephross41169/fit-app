// lib/groupBadges.ts
// ─────────────────────────────────────────────────────────────────────────────
// Group badges — collective, tiered badges a group earns from its members'
// combined cardio. Each member's contribution for a metric accumulates from
// the moment they JOINED the group forward (never pre-join activity), stored
// in group_badge_contributions. The group's total for a metric is the SUM of
// its members' rows; the tier is the highest milestone that total has crossed.
//
// Units match how the post page stores each cardio type:
//   running / walking / biking → MILES        (cardio entry .miles / .distance)
//   swimming                   → YARDS         (.distance, unit yards)
//   rowing                     → METERS        (.distance, unit meters)
// Every type also has a MINUTES badge (cardio entry .duration).
//
// Performance: badge TOTALS load with one lightweight query per group
// (sum of contributions). The ranked CONTRIBUTOR list for a single badge is
// loaded only when the user taps that badge — see fetchBadgeContributors.
// ─────────────────────────────────────────────────────────────────────────────

import { supabase } from "./supabase";
import { TIER_STYLES, type BadgeTier } from "./badgeFamilies";

import { GROUP_BADGES, tierForTotal, parseDur, type GroupBadgeDef, type GroupBadgeMetric } from "./groupBadgeDefs";
export { GROUP_BADGES, tierForTotal, type GroupBadgeDef, type GroupBadgeMetric };

export function getBadgeDef(metric: string): GroupBadgeDef | undefined {
  return GROUP_BADGES.find(b => b.metric === metric);
}

// ── Tier helpers ──────────────────────────────────────────────────────────
/** Tier style (name + colors) for a 1..8 tier, reusing the individual-badge
 *  metal palette so group badges look consistent. Returns null for tier 0. */
export function tierStyle(tier: number): (typeof TIER_STYLES)[BadgeTier] | null {
  if (tier < 1 || tier > 8) return null;
  return TIER_STYLES[tier as BadgeTier];
}

/** Progress info toward the next tier (for a progress bar / "x to GOLD"). */
export function progressInfo(def: GroupBadgeDef, total: number) {
  const tier = tierForTotal(def, total);
  const nextThreshold = tier < 8 ? def.thresholds[tier] : null;
  const prevThreshold = tier > 0 ? def.thresholds[tier - 1] : 0;
  const pct = nextThreshold === null
    ? 1
    : Math.min(1, Math.max(0, (total - prevThreshold) / (nextThreshold - prevThreshold)));
  return { tier, nextThreshold, prevThreshold, pct };
}

// ── Contribution computation ────────────────────────────────────────────────
/** Compute one member's value for a metric from `fromIso` (their join time)
 *  to now, by reading their cardio activity_logs. Distance badges sum the
 *  cardio entries' miles/distance; minute badges sum durations. */
export async function computeBadgeContribution(
  userId: string,
  def: GroupBadgeDef,
  fromIso: string,
): Promise<number> {
  try {
    const { data, error } = await supabase
      .from("activity_logs")
      .select("cardio")
      .eq("user_id", userId)
      .eq("log_type", "workout")
      .eq("workout_category", def.category)
      .gte("logged_at", fromIso);
    if (error || !data) return 0;
    let total = 0;
    for (const row of data as any[]) {
      const arr = Array.isArray(row.cardio) ? row.cardio : [];
      for (const c of arr) {
        if (def.kind === "minutes") {
          total += parseDur(c?.duration);
        } else {
          // distance: prefer numeric .miles (running/walking/biking store it),
          // else parse .distance (swimming yards / rowing meters store the raw
          // value there).
          const v = typeof c?.miles === "number" ? c.miles : parseFloat(c?.distance) || 0;
          total += v;
        }
      }
    }
    return total;
  } catch {
    return 0;
  }
}

// ── Sync (called after a log is saved on the post page) ───────────────────────
/** For every group the user belongs to, recompute their contribution to each
 *  badge metric (from their join date) and upsert it. Fire-and-forget; failures
 *  are swallowed so a sync hiccup never blocks logging. */
export async function syncGroupBadgesForUser(userId: string): Promise<void> {
  try {
    const { data: memberships, error } = await supabase
      .from("group_members")
      .select("group_id, joined_at")
      .eq("user_id", userId);
    if (error || !memberships || memberships.length === 0) return;

    const rows: { group_id: string; user_id: string; metric: string; value: number; updated_at: string }[] = [];
    const nowIso = new Date().toISOString();

    for (const m of memberships as any[]) {
      const from = m.joined_at || "1970-01-01T00:00:00Z";
      // Compute all metrics for this group. (10 metrics, but each is a small
      // indexed query; runs in the background after save.)
      for (const def of GROUP_BADGES) {
        const value = await computeBadgeContribution(userId, def, from);
        if (value > 0) {
          rows.push({ group_id: m.group_id, user_id: userId, metric: def.metric, value, updated_at: nowIso });
        }
      }
    }
    if (rows.length > 0) {
      await (supabase as any)
        .from("group_badge_contributions")
        .upsert(rows, { onConflict: "group_id,user_id,metric" });
    }
  } catch {
    /* best-effort */
  }
}

// ── Reads for the group page ──────────────────────────────────────────────
export interface GroupBadgeTotal {
  metric: GroupBadgeMetric;
  def: GroupBadgeDef;
  total: number;
  tier: number;
}

/** One lightweight query → per-metric totals + tiers for the whole group.
 *  Used to render the badges section. Does NOT load contributor lists. */
export async function fetchGroupBadgeTotals(groupId: string): Promise<GroupBadgeTotal[]> {
  try {
    const { data, error } = await supabase
      .from("group_badge_contributions")
      .select("metric, value")
      .eq("group_id", groupId);
    if (error || !data) return GROUP_BADGES.map(def => ({ metric: def.metric, def, total: 0, tier: 0 }));
    const sums: Record<string, number> = {};
    for (const r of data as any[]) {
      sums[r.metric] = (sums[r.metric] || 0) + (Number(r.value) || 0);
    }
    return GROUP_BADGES.map(def => {
      const total = sums[def.metric] || 0;
      return { metric: def.metric, def, total, tier: tierForTotal(def, total) };
    });
  } catch {
    return GROUP_BADGES.map(def => ({ metric: def.metric, def, total: 0, tier: 0 }));
  }
}

export interface BadgeContributor {
  userId: string;
  name: string;
  username: string | null;
  avatarUrl: string | null;
  value: number;
}

/** Ranked (most → least) list of contributors to ONE badge. Loaded lazily
 *  when a badge is tapped, so it never slows the initial page render. */
export async function fetchBadgeContributors(groupId: string, metric: string): Promise<BadgeContributor[]> {
  try {
    const { data, error } = await supabase
      .from("group_badge_contributions")
      .select("user_id, value")
      .eq("group_id", groupId)
      .eq("metric", metric)
      .gt("value", 0)
      .order("value", { ascending: false });
    if (error || !data || data.length === 0) return [];
    const ids = (data as any[]).map(r => r.user_id);
    // Resolve names/avatars in one query.
    const { data: users } = await supabase
      .from("users")
      .select("id, full_name, username, avatar_url")
      .in("id", ids);
    const byId: Record<string, any> = {};
    (users || []).forEach((u: any) => { byId[u.id] = u; });
    return (data as any[]).map(r => {
      const u = byId[r.user_id] || {};
      return {
        userId: r.user_id,
        name: u.full_name || u.username || "Member",
        username: u.username || null,
        avatarUrl: u.avatar_url || null,
        value: Number(r.value) || 0,
      };
    });
  } catch {
    return [];
  }
}

/** Format a metric value for display (rounds; thousands separators). */
export function formatBadgeValue(def: GroupBadgeDef, value: number): string {
  const rounded = def.kind === "distance" && def.unit === "mi"
    ? Math.round(value * 10) / 10   // miles to 1 decimal
    : Math.round(value);
  return rounded.toLocaleString();
}
