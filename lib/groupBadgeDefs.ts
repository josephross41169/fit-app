// lib/groupBadgeDefs.ts — the group badge catalog + pure helpers, shared by
// the app (lib/groupBadges.ts) and the server (/api/db gch_badges).

export type GroupBadgeMetric =
  | "miles_run"     | "minutes_run"
  | "miles_walked"  | "minutes_walked"
  | "miles_biked"   | "minutes_biked"
  | "yards_swum"    | "minutes_swum"
  | "meters_rowed"  | "minutes_rowed";

export interface GroupBadgeDef {
  metric: GroupBadgeMetric;
  /** Card title, e.g. "Total Miles Run". */
  label: string;
  /** Short noun for the contributor list, e.g. "miles", "min", "m". */
  unit: string;
  /** Emoji shown on the badge. */
  emoji: string;
  /** Which cardio category in activity_logs this reads. */
  category: "running" | "walking" | "biking" | "swimming" | "rowing";
  /** "miles" | "yards" | "meters" reads cardio .miles/.distance; "minutes"
   *  reads cardio .duration. */
  kind: "distance" | "minutes";
  /** Accent color (cardio = red family, matching individual badge categories,
   *  but tinted per sport so each badge is distinguishable). */
  accent: string;
  /** 8 ascending milestones, lowest → highest. Tier N = thresholds[N-1]. */
  thresholds: [number, number, number, number, number, number, number, number];
}

// ── The catalog ──────────────────────────────────────────────────────────────
// Milestones below are sensible defaults — tweak freely. miles_run uses the
// exact sequence requested; the rest are scaled to each activity's nature
// (cycling covers far more distance; swimming/rowing far less; minutes scale
// roughly with how the distances accumulate).
export const GROUP_BADGES: GroupBadgeDef[] = [
  { metric: "miles_run",     label: "Total Miles Run",     unit: "mi",  emoji: "🏃", category: "running",  kind: "distance", accent: "#EF4444",
    thresholds: [500, 1000, 2000, 3000, 5000, 8000, 14000, 20000] },
  { metric: "minutes_run",   label: "Total Minutes Run",   unit: "min", emoji: "⏱️", category: "running",  kind: "minutes",  accent: "#F87171",
    thresholds: [5000, 10000, 20000, 35000, 60000, 100000, 175000, 250000] },

  { metric: "miles_walked",  label: "Total Miles Walked",  unit: "mi",  emoji: "🚶", category: "walking",  kind: "distance", accent: "#22C55E",
    thresholds: [500, 1000, 2000, 4000, 7000, 12000, 18000, 25000] },
  { metric: "minutes_walked",label: "Total Minutes Walked",unit: "min", emoji: "⏱️", category: "walking",  kind: "minutes",  accent: "#4ADE80",
    thresholds: [5000, 12000, 25000, 45000, 80000, 130000, 200000, 300000] },

  { metric: "miles_biked",   label: "Total Miles Biked",   unit: "mi",  emoji: "🚴", category: "biking",   kind: "distance", accent: "#3B82F6",
    thresholds: [1000, 2500, 5000, 10000, 20000, 35000, 60000, 100000] },
  { metric: "minutes_biked", label: "Total Minutes Biked", unit: "min", emoji: "⏱️", category: "biking",   kind: "minutes",  accent: "#60A5FA",
    thresholds: [5000, 12000, 25000, 45000, 80000, 130000, 200000, 300000] },

  { metric: "yards_swum",    label: "Total Yards Swum",    unit: "yd",  emoji: "🏊", category: "swimming", kind: "distance", accent: "#06B6D4",
    thresholds: [10000, 25000, 50000, 100000, 250000, 500000, 1000000, 2000000] },
  { metric: "minutes_swum",  label: "Total Minutes Swum",  unit: "min", emoji: "⏱️", category: "swimming", kind: "minutes",  accent: "#22D3EE",
    thresholds: [2000, 5000, 10000, 20000, 40000, 70000, 120000, 200000] },

  { metric: "meters_rowed",  label: "Total Meters Rowed",  unit: "m",   emoji: "🚣", category: "rowing",   kind: "distance", accent: "#A855F7",
    thresholds: [50000, 150000, 350000, 750000, 1500000, 3000000, 6000000, 10000000] },
  { metric: "minutes_rowed", label: "Total Minutes Rowed", unit: "min", emoji: "⏱️", category: "rowing",   kind: "minutes",  accent: "#C084FC",
    thresholds: [2000, 5000, 10000, 20000, 40000, 70000, 120000, 200000] },
];

/** Highest tier (1..8) whose threshold `total` has reached, or 0 if none. */
export function tierForTotal(def: GroupBadgeDef, total: number): number {
  let t = 0;
  for (let i = 0; i < def.thresholds.length; i++) {
    if (total >= def.thresholds[i]) t = i + 1;
  }
  return t;
}

/** Parse a duration value ("30", 30, "M:SS") to minutes. */
export function parseDur(d: any): number {
  if (d === null || d === undefined) return 0;
  if (typeof d === "number") return Math.max(0, d);
  const s = String(d).trim();
  if (!s) return 0;
  if (s.includes(":")) {
    const p = s.split(":").map(Number);
    if (p.length === 2) return (p[0] || 0) + (p[1] || 0) / 60;
    if (p.length === 3) return (p[0] || 0) * 60 + (p[1] || 0) + (p[2] || 0) / 60;
  }
  const n = parseFloat(s);
  return isNaN(n) ? 0 : Math.max(0, n);
}


/** One cardio entry's value for a badge (miles/yards/meters or minutes). */
export function cardioValue(def: GroupBadgeDef, c: any): number {
  if (def.kind === "minutes") return parseDur(c?.duration);
  return typeof c?.miles === "number" ? c.miles : parseFloat(c?.distance) || 0;
}
