// ─── Sleep (from Garmin / WHOOP, later Apple Watch) ──────────────────────────
// One row per night in `sleep_logs` (night = the date you woke up). Tracked
// sleep lives here, NOT in activity_logs wellness entries.

export type SleepStage = "awake" | "rem" | "light" | "deep";
export type SleepNight = {
  id?: string; user_id: string; night: string; source: string;
  start_at: string | null; end_at: string | null;
  total_min: number; awake_min: number | null; rem_min: number | null; light_min: number | null; deep_min: number | null;
  score: number | null; resting_hr: number | null; hrv: number | null; awakenings: number | null;
  stages: { s: SleepStage; a: string; b: string }[] | null;
};

export const SLEEP_SOURCE_NAMES: Record<string, string> = { garmin: "Garmin", whoop: "WHOOP", apple_health: "Apple Watch" };
export const STAGE_COLORS: Record<SleepStage, string> = { awake: "#F0997B", rem: "#AFA9EC", light: "#5DCAA5", deep: "#185FA5" };
export const STAGE_LABELS: Record<SleepStage, string> = { awake: "Awake", rem: "REM", light: "Light", deep: "Deep" };
export const SLEEP_GOAL_MIN = 480;

/** The device's own score when it sends one; otherwise ours (0–100). */
export function sleepScore(n: SleepNight): number {
  if (n.score != null && n.score > 0) return Math.round(n.score);
  const dur = Math.min(1, n.total_min / SLEEP_GOAL_MIN) * 55;
  const staged = (n.deep_min || 0) + (n.rem_min || 0);
  const restore = n.deep_min != null || n.rem_min != null ? Math.min(1, staged / Math.max(1, n.total_min) / 0.4) * 30 : 22;
  const awake = n.awake_min != null ? Math.max(0, 15 - (n.awake_min / 4)) : 10;
  return Math.max(0, Math.min(100, Math.round(dur + restore + awake)));
}

export function fmtDur(min: number): string {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m} min`;
}

/** If a night came from more than one device, keep the richest record. */
export function bestPerNight(rows: SleepNight[]): Record<string, SleepNight> {
  const rank = (r: SleepNight) => (r.stages?.length ? 4 : 0) + (r.score != null ? 2 : 0) + (r.deep_min != null ? 1 : 0);
  const out: Record<string, SleepNight> = {};
  for (const r of rows) if (!out[r.night] || rank(r) > rank(out[r.night])) out[r.night] = r;
  return out;
}

/** Minutes after midnight for a bedtime (handles times after midnight). */
export function bedMinutes(iso: string): number {
  const d = new Date(iso); let m = d.getHours() * 60 + d.getMinutes();
  if (m < 12 * 60) m += 24 * 60;
  return m;
}
export function fmtClock(minFromMidnight: number): string {
  const m = ((Math.round(minFromMidnight) % 1440) + 1440) % 1440;
  const d = new Date(2000, 0, 1, Math.floor(m / 60), m % 60);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
