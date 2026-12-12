// lib/monthCard.ts
// ─────────────────────────────────────────────────────────────────────────────
// Data for the "Share your month" image (rendered by /api/share-card when the
// body has kind: "month"). Built from the month's activity_logs + badge rows.
//
// Layout (same look as the day card):
//   • "MY MONTH" + month name, name, active days
//   • 4 totals: workouts, lifts, cardio, wellness
//   • two calendars: workout days and wellness days (app green = logged)
//   • Weight lifting: top muscle groups by days trained
//   • Cardio: one row per type with "6 runs" | "14.2 mi" boxes
//   • Wellness: chips with counts
//   • Badges earned this month, marked NEW or LEVEL n
//   • Footer: Livelee + "View my full recap · liveleeapp.com/recap"
// ─────────────────────────────────────────────────────────────────────────────

import { categoryForExercise, cardioChipLabel } from "./workoutStats";
import { autoWellnessStyle } from "./wellnessLabels";
import { BADGES, getBadgePrefix } from "./badges";
import { badgeArt } from "./badgeArt";
import type { ShareFormat } from "./shareCard";

export interface MonthCardData {
  v: 3;
  kind: "month";
  format: ShareFormat;
  name: string;
  username?: string;
  avatarUrl?: string | null;
  monthLabel: string;            // "November"
  yearLabel: string;             // "2026"
  daysInMonth: number;
  activeDays: number;
  totals: { workouts: number; lifts: number; cardio: number; wellness: number };
  workoutDays: number[];         // day-of-month numbers with a workout
  wellnessDays: number[];        // day-of-month numbers with wellness
  lifting: { meta: string; groups: { name: string; days: number }[] } | null;
  cardio: { meta: string; rows: { emoji: string; name: string; count: string; amount: string }[] } | null;
  wellness: { meta: string; items: { emoji: string; name: string; count: number }[] } | null;
  badges: { img: string; note: string }[];   // note: "NEW" or "LEVEL 3"
  recapUrl: string;              // shown on the card, e.g. "liveleeapp.com/recap"
}

// Apple Health imports (daily steps / calories) aren't wellness sessions.
const AUTO_WELLNESS = new Set(["steps", "calories_burned", "active_calories"]);

const WELLNESS_EMOJI: Record<string, string> = {
  "cold plunge": "❄️", "ice bath": "❄️", "cryotherapy": "🥶", "sauna": "🔥", "infrared sauna": "🌅",
  "steam room": "♨️", "red light therapy": "🔴", "meditation": "🧘", "breathwork": "💨", "yoga nidra": "🌙",
  "journaling": "📓", "therapy": "💬", "sound bath": "🎵", "stretching": "🤸", "foam rolling": "🌀",
  "mobility work": "🦵", "massage": "💆", "chiropractic": "🦴", "acupuncture": "📍", "cupping": "🟣",
  "sunlight exposure": "☀️", "grounding": "🌱", "nature walk": "🌲", "hyperbaric oxygen": "💎",
  "compression therapy": "🦿", "float tank": "🌊", "sleep": "😴", "fasting": "⏳", "yoga": "🧘", "pilates": "🧘",
};

const CARDIO_EMOJI: Record<string, string> = {
  Running: "🏃", "Outdoor Run": "🏃", "Treadmill Run": "🏃", "Trail Run": "🏃", Cycling: "🚴", Swimming: "🏊",
  Rowing: "🚣", Walking: "🚶", Hiking: "🥾", HIIT: "⚡", Elliptical: "🔁", "Stair Climber": "🪜",
  Yoga: "🧘", Pilates: "🧘", Boxing: "🥊", Basketball: "🏀", Soccer: "⚽", Tennis: "🎾", Pickleball: "🏓", Golf: "⛳", Climbing: "🧗",
};

/** "Running" → ["run", "runs"]; unknown types → session(s). */
function cardioNoun(name: string): [string, string] {
  const n = name.toLowerCase();
  if (/run/.test(n)) return ["run", "runs"];
  if (/cycl|bike|biking|ride|spin/.test(n)) return ["ride", "rides"];
  if (/swim/.test(n)) return ["swim", "swims"];
  if (/walk/.test(n)) return ["walk", "walks"];
  if (/hike|hiking/.test(n)) return ["hike", "hikes"];
  if (/row/.test(n)) return ["row", "rows"];
  if (/class|hiit|yoga|pilates|boxing/.test(n)) return ["class", "classes"];
  return ["session", "sessions"];
}

/** 95 → "1h 35m", 40 → "40 min", 0 → "". */
export function fmtMins(m: number): string {
  const t = Math.round(m || 0);
  if (!t) return "";
  const h = Math.floor(t / 60), r = t % 60;
  return h ? (r ? `${h}h ${String(r).padStart(2, "0")}m` : `${h}h`) : `${r} min`;
}

const milesOf = (c: any): number => {
  if (typeof c?.miles === "number" && c.miles > 0) return c.miles;
  if (typeof c?.meters === "number" && c.meters > 0) return c.meters / 1609.34;
  const d = parseFloat(String(c?.distance ?? ""));
  return isNaN(d) || d <= 0 ? 0 : d;
};

/**
 * Badges earned in the month, one per badge family (highest tier earned).
 * note = "NEW" when the family's first tier was earned this month (or it's a
 * one-off badge), otherwise "LEVEL n" for a level-up.
 */
export function monthBadges(rows: { badge_id: string; earned_at?: string | null }[], start: Date, end: Date): { id: string; img: string; note: string }[] {
  const inMonth = rows.filter(r => {
    if (!r.earned_at) return false;
    const d = new Date(r.earned_at);
    return d >= start && d <= end;
  });
  const fams = new Map<string, { best: string; bestIdx: number; hadFirst: boolean; when: number }>();
  for (const r of inMonth) {
    const prefix = getBadgePrefix(r.badge_id);
    const ladder = prefix ? BADGES.filter(b => getBadgePrefix(b.id) === prefix) : [];
    const idx = Math.max(0, ladder.findIndex(b => b.id === r.badge_id));
    const key = prefix || r.badge_id;
    const cur = fams.get(key) || { best: r.badge_id, bestIdx: -1, hadFirst: false, when: 0 };
    if (idx > cur.bestIdx) { cur.best = r.badge_id; cur.bestIdx = idx; }
    if (!prefix || idx === 0) cur.hadFirst = true;
    cur.when = Math.max(cur.when, new Date(r.earned_at as string).getTime());
    fams.set(key, cur);
  }
  return Array.from(fams.values())
    .sort((a, b) => b.when - a.when)
    .map(f => ({ id: f.best, img: badgeArt(f.best) || "", note: f.hadFirst ? "NEW" : `LEVEL ${f.bestIdx + 1}` }))
    .filter(b => b.img);
}

/**
 * @param logs   workout + wellness activity_logs rows (any range; filtered here)
 * @param badgeRows the user's badge rows (badge_id, earned_at)
 * @param monthStart first day of the month
 */
export function buildMonthCard(
  logs: any[],
  badgeRows: { badge_id: string; earned_at?: string | null }[],
  owner: { name: string; username?: string; avatarUrl?: string | null },
  monthStart: Date,
  format: ShareFormat,
): MonthCardData {
  const start = new Date(monthStart.getFullYear(), monthStart.getMonth(), 1);
  const end = new Date(start.getFullYear(), start.getMonth() + 1, 0, 23, 59, 59, 999);
  const daysInMonth = end.getDate();
  const inMonth = (logs || []).filter(l => {
    const d = new Date(l.logged_at || l.created_at || 0);
    return !isNaN(d.getTime()) && d >= start && d <= end;
  });
  const dayOf = (l: any) => new Date(l.logged_at || l.created_at).getDate();
  const workouts = inMonth.filter(l => l.log_type === "workout");
  const wellnessLogs = inMonth.filter(l => l.log_type === "wellness" && !AUTO_WELLNESS.has(String(l.wellness_type || "").toLowerCase().trim()));

  const workoutDays = new Set<number>(), wellnessDays = new Set<number>();
  workouts.forEach(w => workoutDays.add(dayOf(w)));
  wellnessLogs.forEach(w => wellnessDays.add(dayOf(w)));

  // ── Lifting: muscle groups counted once per day ──
  let lifts = 0, liftMinutes = 0;
  const dayGroups = new Map<number, Set<string>>();
  // ── Cardio by type ──
  const cardio = new Map<string, { count: number; minutes: number; miles: number }>();
  const addCardio = (label: string, mins: number, miles: number) => {
    const cur = cardio.get(label) || { count: 0, minutes: 0, miles: 0 };
    cur.count += 1; cur.minutes += mins; cur.miles += miles; cardio.set(label, cur);
  };
  workouts.forEach(w => {
    const exs = (w.exercises || []).filter((e: any) => e?.name);
    const picked: string[] = Array.isArray(w.muscle_groups) ? w.muscle_groups.filter((g: any) => g && g !== "Cardio") : [];
    if (exs.length || picked.length) {
      lifts += 1;
      liftMinutes += Number(w.workout_duration_min) || 0;
      const hit = dayGroups.get(dayOf(w)) || new Set<string>();
      picked.forEach(g => hit.add(g));
      if (!picked.length) exs.forEach((e: any) => { const c = categoryForExercise(e.name); if (c && c !== "Cardio") hit.add(c); });
      dayGroups.set(dayOf(w), hit);
    }
    const cs = (w.cardio || []).filter(Boolean);
    cs.forEach((c: any) => addCardio(cardioChipLabel(c) || "Cardio", parseFloat(String(c.duration)) || 0, milesOf(c)));
    if (!cs.length && !exs.length && !picked.length && w.workout_category && w.workout_category !== "lifting") {
      const cat = String(w.workout_category).replace(/[_-]+/g, " ").replace(/\b\w/g, (ch: string) => ch.toUpperCase());
      addCardio(cat, Number(w.workout_duration_min) || 0, 0);
    }
  });
  const groupCounts = new Map<string, number>();
  dayGroups.forEach(set => set.forEach(g => groupCounts.set(g, (groupCounts.get(g) || 0) + 1)));
  const groups = Array.from(groupCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, days]) => ({ name, days }));

  const cardioRows = Array.from(cardio.entries()).sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).map(([name, v]) => {
    const [one, many] = cardioNoun(name);
    return {
      emoji: CARDIO_EMOJI[name] || "🔥",
      name,
      count: `${v.count} ${v.count === 1 ? one : many}`,
      amount: v.miles > 0 ? `${Math.round(v.miles * 10) / 10} mi` : (fmtMins(v.minutes) || "—"),
    };
  });
  const cardioSessions = Array.from(cardio.values()).reduce((s, v) => s + v.count, 0);
  const cardioMinutes = Array.from(cardio.values()).reduce((s, v) => s + v.minutes, 0);

  // ── Wellness by type ──
  const well = new Map<string, { count: number; minutes: number; emoji: string }>();
  wellnessLogs.forEach(l => {
    const name = String(l.wellness_type || "Wellness");
    const cur = well.get(name) || { count: 0, minutes: 0, emoji: l.wellness_emoji || WELLNESS_EMOJI[name.toLowerCase().trim()] || autoWellnessStyle(name)?.emoji || "🌿" };
    cur.count += 1; cur.minutes += Number(l.wellness_duration_min) || 0; well.set(name, cur);
  });
  const wellItems = Array.from(well.entries()).sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).map(([name, v]) => ({ emoji: v.emoji, name, count: v.count }));
  const wellMinutes = Array.from(well.values()).reduce((s, v) => s + v.minutes, 0);

  const sessionsLabel = (n: number) => `${n} session${n === 1 ? "" : "s"}`;
  const activeDays = new Set<number>([...Array.from(workoutDays), ...Array.from(wellnessDays)]).size;

  return {
    v: 3,
    kind: "month",
    format,
    name: owner.name || owner.username || "Livelee athlete",
    username: owner.username || undefined,
    avatarUrl: owner.avatarUrl || null,
    monthLabel: start.toLocaleString("en-US", { month: "long" }),
    yearLabel: String(start.getFullYear()),
    daysInMonth,
    activeDays,
    totals: { workouts: workouts.length, lifts, cardio: cardioSessions, wellness: wellnessLogs.length },
    workoutDays: Array.from(workoutDays).sort((a, b) => a - b),
    wellnessDays: Array.from(wellnessDays).sort((a, b) => a - b),
    lifting: lifts ? { meta: [sessionsLabel(lifts), fmtMins(liftMinutes)].filter(Boolean).join(" · "), groups } : null,
    cardio: cardioRows.length ? { meta: [sessionsLabel(cardioSessions), fmtMins(cardioMinutes)].filter(Boolean).join(" · "), rows: cardioRows } : null,
    wellness: wellItems.length ? { meta: [sessionsLabel(wellnessLogs.length), fmtMins(wellMinutes)].filter(Boolean).join(" · "), items: wellItems } : null,
    badges: monthBadges(badgeRows, start, end).map(b => ({ img: b.img, note: b.note })),
    recapUrl: "liveleeapp.com/recap",
  };
}
