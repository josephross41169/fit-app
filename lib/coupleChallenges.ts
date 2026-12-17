// ─── Couples challenge engine ────────────────────────────────────────────────
// Two partners, 7/14/21/30 days. Each day: 1 cardio + 1 gym lift (if gym) +
// 1 bodyweight + 1 wellness task, picked from what the couple has access to and scaled to
// their intensity. Picks are deterministic per (challenge, day) so both
// partners see the same tasks without storing anything. Tasks check
// themselves off from activity_logs.

import { dayOf, addDays, daysBetween } from "./groupChallenges";

export type AccessId = "gym" | "pool" | "cold_plunge" | "sauna" | "outdoor_bike" | "hiking" | "nature_trails";
export const CC_ACCESS: { id: AccessId; label: string; icon: string }[] = [
  { id: "gym", label: "Full gym", icon: "🏋️" },
  { id: "pool", label: "Pool", icon: "🏊" },
  { id: "cold_plunge", label: "Cold plunge", icon: "🧊" },
  { id: "sauna", label: "Sauna", icon: "🔥" },
  { id: "outdoor_bike", label: "Outdoor bike", icon: "🚴" },
  { id: "hiking", label: "Hiking", icon: "⛰️" },
  { id: "nature_trails", label: "Nature trails", icon: "🌲" },
];
export type Intensity = "chill" | "moderate" | "intense";
export const CC_INTENSITIES: { id: Intensity; label: string }[] = [
  { id: "chill", label: "Chill" }, { id: "moderate", label: "Moderate" }, { id: "intense", label: "Intense" },
];
export const CC_LENGTHS = [7, 14, 21, 30];

export type CMetric =
  | "run_mi" | "walk_mi" | "hike_mi" | "trail_mi" | "bike_mi" | "swim_min" | "cardio_min" | "steps"
  | "lift_min" | "bw_min" | "pushups" | "squats" | "situps" | "lunges"
  | "stretch_min" | "meditation_min" | "water_oz" | "sauna_min" | "plunge_min" | "read_pages";
export type CMetrics = Partial<Record<CMetric, number>>;

/** combined: both partners' amounts add up · each: both must hit it · together: one log counts for both */
export type Mode = "combined" | "each" | "together";
export type Cat = "cardio" | "lifting" | "bodyweight" | "wellness";
type Def = {
  id: string; cat: Cat; emoji: string; needs?: AccessId; without?: AccessId; mode: Mode;
  metric: CMetric; unit: string; t: [number, number, number]; label: (n: string) => string;
  manual?: boolean; // can't be seen in logs — each partner taps when done
};

const DEFS: Def[] = [
  // Cardio
  { id: "run", cat: "cardio", emoji: "🏃", mode: "combined", metric: "run_mi", unit: "mi", t: [2, 4, 7], label: n => `Run ${n} miles together` },
  { id: "walk", cat: "cardio", emoji: "🚶", mode: "combined", metric: "walk_mi", unit: "mi", t: [3, 5, 8], label: n => `Walk ${n} miles together` },
  { id: "cardio_each", cat: "cardio", emoji: "❤️‍🔥", mode: "each", metric: "cardio_min", unit: "min", t: [20, 30, 45], label: n => `${n} min of cardio each` },
  { id: "steps", cat: "cardio", emoji: "👟", mode: "each", metric: "steps", unit: "steps", t: [6000, 8000, 12000], label: n => `${n} steps each` },
  { id: "bike", cat: "cardio", emoji: "🚴", needs: "outdoor_bike", mode: "combined", metric: "bike_mi", unit: "mi", t: [8, 15, 25], label: n => `Ride ${n} miles together` },
  { id: "swim", cat: "cardio", emoji: "🏊", needs: "pool", mode: "each", metric: "swim_min", unit: "min", t: [15, 25, 40], label: n => `Swim ${n} min each` },
  { id: "hike", cat: "cardio", emoji: "⛰️", needs: "hiking", mode: "together", metric: "hike_mi", unit: "mi", t: [2, 3, 5], label: n => `Hike ${n} miles together` },
  { id: "trail", cat: "cardio", emoji: "🌲", needs: "nature_trails", mode: "together", metric: "trail_mi", unit: "mi", t: [2, 3, 4], label: n => `Walk a nature trail together, ${n} mi` },
  // Lifting — with a gym
  { id: "upper", cat: "lifting", emoji: "💪", needs: "gym", mode: "each", metric: "lift_min", unit: "min", t: [20, 30, 45], label: n => `Upper body, ${n}+ min each` },
  { id: "legs", cat: "lifting", emoji: "🦵", needs: "gym", mode: "each", metric: "lift_min", unit: "min", t: [20, 30, 45], label: n => `Leg day, ${n}+ min each` },
  { id: "push", cat: "lifting", emoji: "🏋️", needs: "gym", mode: "each", metric: "lift_min", unit: "min", t: [20, 30, 45], label: n => `Push day, ${n}+ min each` },
  { id: "pull", cat: "lifting", emoji: "🏋️", needs: "gym", mode: "each", metric: "lift_min", unit: "min", t: [20, 30, 45], label: n => `Pull day, ${n}+ min each` },
  { id: "full", cat: "lifting", emoji: "🔥", needs: "gym", mode: "each", metric: "lift_min", unit: "min", t: [25, 35, 50], label: n => `Full body, ${n}+ min each` },
  // Bodyweight — every day, for everyone
  { id: "pushups", cat: "bodyweight", emoji: "💥", mode: "combined", metric: "pushups", unit: "reps", t: [60, 120, 200], label: n => `${n} push-ups together` },
  { id: "squats", cat: "bodyweight", emoji: "🦵", mode: "combined", metric: "squats", unit: "reps", t: [100, 180, 300], label: n => `${n} bodyweight squats together` },
  { id: "situps", cat: "bodyweight", emoji: "🔥", mode: "combined", metric: "situps", unit: "reps", t: [60, 120, 200], label: n => `${n} sit-ups or crunches together` },
  { id: "lunges", cat: "bodyweight", emoji: "🚶", mode: "combined", metric: "lunges", unit: "reps", t: [60, 100, 160], label: n => `${n} lunges together` },
  { id: "bodyweight", cat: "bodyweight", emoji: "🤸", mode: "each", metric: "bw_min", unit: "min", t: [15, 25, 40], label: n => `Bodyweight workout, ${n}+ min each` },
  // Wellness
  { id: "stretch", cat: "wellness", emoji: "🧘", mode: "together", metric: "stretch_min", unit: "min", t: [10, 15, 25], label: n => `Stretch ${n} min together` },
  { id: "meditate", cat: "wellness", emoji: "🌿", mode: "together", metric: "meditation_min", unit: "min", t: [5, 10, 15], label: n => `Meditate ${n} min together` },
  { id: "read", cat: "wellness", emoji: "📖", mode: "each", metric: "read_pages", unit: "pages", t: [10, 20, 30], label: n => `Read ${n} pages each`, manual: true },
  { id: "sauna", cat: "wellness", emoji: "🔥", needs: "sauna", mode: "together", metric: "sauna_min", unit: "min", t: [10, 15, 20], label: n => `${n} min sauna together` },
  { id: "plunge", cat: "wellness", emoji: "🧊", needs: "cold_plunge", mode: "each", metric: "plunge_min", unit: "min", t: [2, 3, 5], label: n => `${n} min cold plunge each` },
];

export type CTask = { id: string; cat: Cat; emoji: string; mode: Mode; metric: CMetric; unit: string; target: number; label: string; manual?: boolean };

const fmtN = (n: number) => n >= 1000 ? n.toLocaleString("en-US") : String(n);
const IDX: Record<Intensity, 0 | 1 | 2> = { chill: 0, moderate: 1, intense: 2 };

function hash(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Tasks for days 1..upTo (inclusive). Same input → same plan for both partners. */
export function planDays(c: { id: string; access: string[]; intensity: Intensity }, upTo: number): CTask[][] {
  const acc = new Set(c.access || []);
  const lvl = IDX[c.intensity] ?? 1;
  const pool = (cat: Cat) => DEFS.filter(d => d.cat === cat && (!d.needs || acc.has(d.needs)) && (!d.without || !acc.has(d.without)));
  const out: CTask[][] = [];
  const last: Partial<Record<Cat, string>> = {};
  for (let day = 1; day <= upTo; day++) {
    const r = rng(hash(`${c.id}:${day}`));
    const tasks: CTask[] = [];
    // Gym lifting only for couples with a gym; bodyweight every day for everyone.
    const cats: Cat[] = acc.has("gym") ? ["cardio", "lifting", "bodyweight", "wellness"] : ["cardio", "bodyweight", "wellness"];
    for (const cat of cats) {
      // Equipment they ticked shows up more often.
      const weighted = pool(cat).flatMap(d => (d.needs ? [d, d] : [d]));
      let options = weighted.filter(d => d.id !== last[cat]);
      if (!options.length) options = weighted;
      const d = options[Math.floor(r() * options.length)];
      last[cat] = d.id;
      const target = d.t[lvl];
      tasks.push({ id: d.id, cat, emoji: d.emoji, mode: d.mode, metric: d.metric, unit: d.unit, target, label: d.label(fmtN(target)), ...(d.manual ? { manual: true } : {}) });
    }
    out.push(tasks);
  }
  return out;
}

// ── Metrics from activity_logs ──
const num = (v: any) => { const n = parseFloat(String(v ?? "").replace(/[^\d.]/g, "")); return Number.isFinite(n) ? n : 0; };
export const CC_LOG_COLUMNS = "user_id, log_type, logged_at, created_at, exercises, cardio, workout_category, workout_duration_min, wellness_type, wellness_duration_min, steps, water_oz, notes";

export function ccMetrics(logs: any[], tz: number): Record<string, Record<string, CMetrics>> {
  const out: Record<string, Record<string, CMetrics>> = {};
  const bump = (m: CMetrics, k: CMetric, v: number) => { if (v) m[k] = (m[k] || 0) + v; };
  for (const r of logs || []) {
    const ts = r.logged_at || r.created_at;
    if (!ts || !r.user_id) continue;
    const day = dayOf(ts, tz);
    const byDay = (out[r.user_id] = out[r.user_id] || {});
    const m = (byDay[day] = byDay[day] || {});
    if (r.log_type === "workout") {
      const exs = Array.isArray(r.exercises) ? r.exercises.filter((e: any) => e?.name) : [];
      const cardio = Array.isArray(r.cardio) ? r.cardio.filter(Boolean) : [];
      let cardioMin = 0;
      for (const c of cardio) {
        const kind = `${c.type || ""} ${c.run_type || ""}`.toLowerCase();
        const dist = num(c.distance) || num(c.miles);
        const mins = num(c.duration);
        cardioMin += mins;
        if (/swim/.test(kind)) bump(m, "swim_min", mins);
        else if (/hik/.test(kind)) { bump(m, "hike_mi", dist); bump(m, "trail_mi", dist); }
        else if (/walk/.test(kind)) { bump(m, "walk_mi", dist); if (!/treadmill/.test(kind)) bump(m, "trail_mi", dist); }
        else if (/run|jog|treadmill/.test(kind)) { bump(m, "run_mi", dist); if (/trail/.test(kind)) bump(m, "trail_mi", dist); }
        else if (/bik|cycl/.test(kind) && !/spin|stationary|indoor|peloton/.test(kind)) bump(m, "bike_mi", dist);
      }
      const total = num(r.workout_duration_min) || cardioMin;
      bump(m, "cardio_min", cardioMin || (cardio.length ? total : 0));
      if (exs.length) {
        const liftMin = Math.max(0, total - cardioMin) || total || 30;
        bump(m, "lift_min", liftMin);
        // All exercises with no weight (or an ab/finisher circuit) → a bodyweight workout
        if (exs.every((e: any) => e.isCircuit || e.bodyweight || !num(e.weight))) bump(m, "bw_min", liftMin);
        else for (const e of exs) if (e.isCircuit) bump(m, "bw_min", num(e.circuitMinutes) || 10);
        for (const e of exs) {
          if (e.isCircuit || e.timed) continue;
          const nm = String(e.name || "").toLowerCase();
          const bw = e.bodyweight || !num(e.weight);
          const k: CMetric | null =
            /push[\s-]?ups?\b|pushups?\b|press[\s-]?ups?\b/.test(nm) && !/press$|jerk|sled/.test(nm) ? "pushups"
            : /squat/.test(nm) && bw && !/barbell|hack|goblet|smith|leg press|front/.test(nm) ? "squats"
            : (/sit[\s-]?ups?\b|situps?\b/.test(nm) || (/crunch/.test(nm) && !/cable|machine/.test(nm))) ? "situps"
            : /lunge/.test(nm) && bw ? "lunges" : null;
          if (!k) continue;
          const arr = Array.isArray(e.repsArr) && e.repsArr.some((x: any) => num(x)) ? e.repsArr : Array(parseInt(String(e.sets)) || 1).fill(e.reps);
          bump(m, k, arr.reduce((s: number, x: any) => s + num(x), 0));
        }
      }
    } else if (r.log_type === "nutrition") {
      bump(m, "water_oz", num(r.water_oz));
    } else if (r.log_type === "wellness") {
      const t = String(r.wellness_type || "").toLowerCase();
      if (t === "steps") { bump(m, "steps", num(r.steps) || num(String(r.notes || "").replace(/[^\d]/g, ""))); continue; }
      // No duration logged → count it as a normal-length session.
      const mins = num(r.wellness_duration_min);
      if (/cold|ice bath|cryo/.test(t)) bump(m, "plunge_min", mins || 3);
      else if (/sauna|steam/.test(t)) bump(m, "sauna_min", mins || 15);
      else if (/meditat|breath|mindful|nidra/.test(t)) bump(m, "meditation_min", mins || 10);
      else if (/yoga|pilates|stretch|mobility|foam/.test(t)) bump(m, "stretch_min", mins || 15);
    }
  }
  return out;
}

export type TaskResult = CTask & {
  value: number; progress: number; done: boolean;
  contrib: { userId: string; value: number; done: boolean }[];
};

/** Key for a tap-to-check task (stored in couple_challenges.checkins). */
export const checkKey = (day: number, taskId: string, userId: string) => `${day}:${taskId}:${userId}`;

/** Score one day's tasks for the two partners (ids in order [a, b]). */
export function scoreDay(tasks: CTask[], ids: [string, string], mA: CMetrics, mB: CMetrics, day = 0, checks: Record<string, any> = {}): TaskResult[] {
  return tasks.map(t => {
    const manualVal = (uid: string) => (checks[checkKey(day, t.id, uid)] ? t.target : 0);
    const a = t.manual ? manualVal(ids[0]) : Math.round((mA[t.metric] || 0) * 10) / 10;
    const b = t.manual ? manualVal(ids[1]) : Math.round((mB[t.metric] || 0) * 10) / 10;
    let value: number, done: boolean, progress: number;
    if (t.mode === "combined") { value = Math.round((a + b) * 10) / 10; done = value >= t.target; progress = value / t.target; }
    else if (t.mode === "each") { value = (a >= t.target ? 1 : 0) + (b >= t.target ? 1 : 0); done = value === 2; progress = (Math.min(1, a / t.target) + Math.min(1, b / t.target)) / 2; }
    else { value = Math.max(a, b); done = value >= t.target; progress = value / t.target; }
    const contrib = [{ userId: ids[0], value: a, done: a >= t.target }, { userId: ids[1], value: b, done: b >= t.target }]
      .sort((x, y) => y.value - x.value);
    return { ...t, value, done, progress: Math.max(0, Math.min(1, progress)), contrib };
  });
}

export function ccEndDate(c: { start_date: string; days: number }) { return addDays(c.start_date, c.days - 1); }
export function ccDayNum(c: { start_date: string }, today: string) { return daysBetween(c.start_date, today) + 1; }

/** How many photos the collage uses (largest grid size ≤ picked). */
export const COLLAGE_SIZES = [1, 2, 3, 4, 6, 9, 12, 16];
export function collageGrid(n: number): { count: number; cols: number; rows: number } {
  const count = [...COLLAGE_SIZES].reverse().find(s => s <= n) || 0;
  const map: Record<number, [number, number]> = { 1: [1, 1], 2: [2, 1], 3: [3, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3], 12: [3, 4], 16: [4, 4] };
  const [cols, rows] = map[count] || [1, 1];
  return { count, cols, rows };
}
