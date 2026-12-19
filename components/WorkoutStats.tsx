"use client";
// Stats → Workout tab. Pick a week, one of the last 12 months, or a year.
// Lifting first (calendar, days, avg/week, volume, volume by muscle, PRs,
// usual time, most-done exercises), then cardio (calendar for any cardio,
// then one card per type that was actually logged in the period).

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";

type Mode = "week" | "month" | "year";

const C = {
  text: "#F0F0F0", sub: "#9CA3AF", dim: "#6B7280",
  card: "#111118", cell: "#1A1F1C", border: "#1E1E2E",
  lift: "#4A9D6E", liftText: "#5DCAA5", cardio: "#378ADD", cardioText: "#85B7EB", gold: "#F5A623",
};

const MUSCLES: [string, string[]][] = [
  ["Chest", ["chest", "bench", "pec", "fly", "flye", "incline", "decline", "push-up", "pushup", "dip"]],
  ["Back", ["back", "row", "pull", "lat", "deadlift", "rdl", "rhomboid", "trap", "rack pull", "pulldown", "chin"]],
  ["Legs", ["leg", "squat", "lunge", "quad", "hamstring", "glute", "calf", "hip thrust", "step-up", "split squat"]],
  ["Shoulders", ["shoulder", "ohp", "overhead", "lateral", "delt", "arnold", "shrug", "face pull", "military"]],
  ["Arms", ["curl", "tricep", "bicep", "hammer", "skull", "pushdown", "extension", "preacher", "close grip"]],
  ["Core", ["abs", "core", "crunch", "plank", "sit-up", "situp", "oblique", "hanging leg", "russian twist"]],
];
const muscleOf = (name: string) => {
  const n = (name || "").toLowerCase();
  for (const [g, kws] of MUSCLES) if (kws.some((k) => n.includes(k))) return g;
  return "Other";
};
const CARDIO: [string, string, string[]][] = [
  ["Running", "🏃", ["run", "jog", "sprint", "treadmill", "trail"]],
  ["Cycling", "🚴", ["cycle", "bike", "cycling", "spin"]],
  ["Swimming", "🏊", ["swim"]],
  ["Rowing", "🚣", ["row"]],
  ["Elliptical", "⚡", ["elliptical"]],
  ["Stair climber", "🪜", ["stair"]],
  ["HIIT", "🔥", ["hiit"]],
  ["Walking", "🚶", ["walk"]],
  ["Hiking", "🥾", ["hike", "hiking"]],
];
const cardioType = (raw: string) => {
  const s = (raw || "").toLowerCase();
  for (const [label, , keys] of CARDIO) if (keys.some((k) => s.includes(k))) return label;
  return "Other";
};
const cardioEmoji = (t: string) => CARDIO.find((c) => c[0] === t)?.[1] || "💨";

// ── dates (all local time) ──────────────────────────────────────────────────
const dkey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
function mondayOf(d: Date) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function periodOf(mode: Mode, offset: number) {
  const now = new Date();
  if (mode === "week") { const start = addDays(mondayOf(now), -7 * offset); return { start, end: addDays(start, 7) }; }
  if (mode === "month") { const start = new Date(now.getFullYear(), now.getMonth() - offset, 1); return { start, end: new Date(start.getFullYear(), start.getMonth() + 1, 1) }; }
  const start = new Date(now.getFullYear() - offset, 0, 1); return { start, end: new Date(start.getFullYear() + 1, 0, 1) };
}
function periodLabel(mode: Mode, start: Date, end: Date) {
  if (mode === "year") return String(start.getFullYear());
  if (mode === "month") return start.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const last = addDays(end, -1);
  const f = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${f(start)} – ${start.getMonth() === last.getMonth() ? last.getDate() : f(last)}`;
}
const MAX_BACK: Record<Mode, number> = { week: 52, month: 11, year: 4 };

// ── number helpers ──────────────────────────────────────────────────────────
const n0 = (v: any) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : 0; };
const round1 = (n: number) => Math.round(n * 10) / 10;
const fmtNum = (n: number) => Math.round(n).toLocaleString("en-US");
const miles = (c: any) => n0(c.distance) || n0(c.miles);
function exVolume(e: any) {
  const ws = Array.isArray(e.weights) ? e.weights : null;
  const rs = Array.isArray(e.repsArr) ? e.repsArr : null;
  if (ws && ws.length) return ws.reduce((s: number, w: any, i: number) => s + n0(w) * n0(rs?.[i] ?? e.reps), 0);
  return n0(e.weight) * n0(e.reps) * (n0(e.sets) || 1);
}
function hourLabel(h: number) {
  const f = (x: number) => { const hr = ((x + 11) % 12) + 1; return `${hr}`; };
  const ap = (x: number) => (x % 24 < 12 ? "am" : "pm");
  return ap(h) === ap(h + 1) ? `${f(h)}–${f(h + 1)} ${ap(h)}` : `${f(h)} ${ap(h)}–${f(h + 1)} ${ap(h + 1)}`;
}

// ── calendar ────────────────────────────────────────────────────────────────
function MonthGrid({ year, month, days, color, size, labels = true, title }: { year: number; month: number; days: Set<string>; color: string; size: number; labels?: boolean; title?: string }) {
  const first = new Date(year, month, 1);
  const pad = (first.getDay() + 6) % 7;
  const count = new Date(year, month + 1, 0).getDate();
  const today = dkey(new Date());
  const cells: (number | null)[] = [...Array(pad).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  return (
    <div>
      {title && <div style={{ fontSize: 10.5, color: C.sub, fontWeight: 700, marginBottom: 3 }}>{title}</div>}
      <div style={{ display: "grid", gridTemplateColumns: `repeat(7, ${size}px)`, gap: size > 14 ? 4 : 2 }}>
        {labels && ["M", "T", "W", "T", "F", "S", "S"].map((d, i) => <div key={i} style={{ fontSize: 9.5, color: C.dim, textAlign: "center" }}>{d}</div>)}
        {cells.map((d, i) => {
          if (d == null) return <div key={i} />;
          const k = `${year}-${String(month + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
          const on = days.has(k);
          const future = k > today;
          return (
            <div key={i} title={k} style={{
              width: size, height: size, borderRadius: size > 14 ? 6 : 2, background: on ? color : C.cell,
              opacity: future ? 0.35 : 1, display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: size > 14 ? 10.5 : 0, color: on ? "#fff" : C.dim, fontWeight: on ? 800 : 500,
              outline: k === today ? `1.5px solid ${C.sub}` : "none", outlineOffset: -1,
            }}>{size > 14 ? d : ""}</div>
          );
        })}
      </div>
    </div>
  );
}
export function Calendar({ mode, start, days, color, small }: { mode: Mode; start: Date; days: Set<string>; color: string; small?: boolean }) {
  if (mode === "week") {
    const today = dkey(new Date());
    return (
      <div style={{ display: "grid", gridTemplateColumns: `repeat(7, ${small ? 26 : 30}px)`, gap: 4 }}>
        {Array.from({ length: 7 }, (_, i) => {
          const d = addDays(start, i); const k = dkey(d); const on = days.has(k);
          return (
            <div key={i} style={{ textAlign: "center" }}>
              <div style={{ fontSize: 9.5, color: C.dim, marginBottom: 2 }}>{"MTWTFSS"[i]}</div>
              <div style={{ height: small ? 26 : 30, borderRadius: 6, background: on ? color : C.cell, opacity: k > today ? 0.35 : 1, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 10.5, color: on ? "#fff" : C.dim, fontWeight: on ? 800 : 500, outline: k === today ? `1.5px solid ${C.sub}` : "none", outlineOffset: -1 }}>{d.getDate()}</div>
            </div>
          );
        })}
      </div>
    );
  }
  if (mode === "month") return <MonthGrid year={start.getFullYear()} month={start.getMonth()} days={days} color={color} size={small ? 22 : 26} />;
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${small ? 70 : 80}px, 1fr))`, gap: 10, width: "100%" }}>
      {Array.from({ length: 12 }, (_, m) => (
        <MonthGrid key={m} year={start.getFullYear()} month={m} days={days} color={color} size={small ? 8 : 9} labels={false}
          title={new Date(start.getFullYear(), m, 1).toLocaleDateString("en-US", { month: "short" })} />
      ))}
    </div>
  );
}

// ── small UI ────────────────────────────────────────────────────────────────
const card: React.CSSProperties = { background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", marginBottom: 10 };
function Stat({ label, value, color = C.text, sub }: { label: string; value: string | number; color?: string; sub?: string }) {
  return (
    <div>
      <div style={{ fontSize: 10.5, color: C.sub, fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 900, color, marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: 11, color: C.dim }}>{sub}</div>}
    </div>
  );
}
function Section({ icon, title }: { icon: string; title: string }) {
  return <div style={{ fontSize: 17, fontWeight: 900, margin: "22px 0 10px", display: "flex", alignItems: "center", gap: 8 }}><span>{icon}</span>{title}</div>;
}
function Empty({ text }: { text: string }) {
  return <div style={{ ...card, textAlign: "center", color: C.sub, fontSize: 13, padding: 22 }}>{text}</div>;
}

// ── analysis ────────────────────────────────────────────────────────────────
const PUSH = ["chest", "bench", "pec", "fly", "flye", "incline", "decline", "push", "dip", "shoulder press", "ohp", "overhead", "lateral", "delt", "arnold", "military", "tricep", "skull", "pushdown", "close grip"];
const PULL = ["back", "row", "pull", "lat", "deadlift", "rdl", "rhomboid", "chin", "curl", "bicep", "hammer", "preacher", "face pull", "shrug", "rack pull"];
const LEGS = ["leg", "squat", "lunge", "quad", "hamstring", "glute", "calf", "hip thrust", "step-up", "split squat"];
function splitOf(name: string): "Push" | "Pull" | "Legs" | null {
  const n = (name || "").toLowerCase();
  if (n.includes("leg curl") || LEGS.some((k) => n.includes(k))) return "Legs";
  if (PULL.some((k) => n.includes(k))) return "Pull";
  if (PUSH.some((k) => n.includes(k))) return "Push";
  return null;
}
function setsOf(e: any) { const ws = Array.isArray(e.weights) ? e.weights.length : 0; const rs = Array.isArray(e.repsArr) ? e.repsArr.length : 0; return Math.max(ws, rs, n0(e.sets) || 1); }
function repsOf(e: any) {
  if (Array.isArray(e.repsArr) && e.repsArr.length) return e.repsArr.reduce((a: number, r: any) => a + n0(r), 0);
  return n0(e.reps) * setsOf(e);
}
function maxWeight(e: any) { const ws = Array.isArray(e.weights) && e.weights.length ? e.weights : [e.weight]; return Math.max(0, ...ws.map(n0)); }
const PACE_TYPES = ["Running", "Walking", "Hiking"];
const fmtPace = (minPerMi: number) => { const m = Math.floor(minPerMi); const sec = Math.round((minPerMi - m) * 60); return `${sec === 60 ? m + 1 : m}:${String(sec === 60 ? 0 : sec).padStart(2, "0")}`; };
const fmtDur = (min: number) => (min >= 60 ? `${Math.floor(min / 60)}h ${Math.round(min % 60)}m` : `${Math.round(min)} min`);

/** Buckets for the bar charts: days in week view, weeks in month view, months in year view. */
function bucketsOf(mode: Mode, start: Date, end: Date) {
  const out: { from: Date; to: Date; label: string }[] = [];
  if (mode === "week") for (let i = 0; i < 7; i++) { const d = addDays(start, i); out.push({ from: d, to: addDays(d, 1), label: "MTWTFSS"[i] }); }
  else if (mode === "month") { for (let w = mondayOf(start); w < end; w = addDays(w, 7)) out.push({ from: w, to: addDays(w, 7), label: w.toLocaleDateString("en-US", { month: "short", day: "numeric" }) }); }
  else for (let m = 0; m < 12; m++) { const f = new Date(start.getFullYear(), m, 1); out.push({ from: f, to: new Date(start.getFullYear(), m + 1, 1), label: f.toLocaleDateString("en-US", { month: "narrow" }) }); }
  return out;
}

function analyze(all: any[], start: Date, end: Date) {
  const logs = all.filter((l) => { const t = new Date(l.logged_at); return t >= start && t < end; });
  const liftDays = new Set<string>(), cardioDays = new Set<string>();
  const hours: number[] = Array(24).fill(0);
  const weekdays: number[] = Array(7).fill(0);
  const muscleVol: Record<string, number> = {};
  const exCount: Record<string, { name: string; n: number }> = {};
  const best: Record<string, number> = {};
  const split = { Push: 0, Pull: 0, Legs: 0 };
  let volume = 0, sets = 0, reps = 0;
  const durs: number[] = [];
  let cardioMin = 0;
  const types: Record<string, { days: Set<string>; n: number; min: number; minN: number; mi: number; miN: number; longest: number; paceMin: number; paceMi: number; bestPace: number; hours: number[]; entries: { t: Date; mi: number }[] }> = {};

  for (const l of logs) {
    const d = new Date(l.logged_at); const k = dkey(d);
    const exs = (Array.isArray(l.exercises) ? l.exercises : []).filter((e: any) => e?.name);
    const cas = (Array.isArray(l.cardio) ? l.cardio : []).filter((c: any) => c && (c.type || c.name));
    if (exs.length) {
      if (!liftDays.has(k)) weekdays[(d.getDay() + 6) % 7]++;
      liftDays.add(k); hours[d.getHours()]++;
      if (n0(l.workout_duration_min) > 0) durs.push(n0(l.workout_duration_min));
      const seen = new Set<string>();
      for (const e of exs) {
        const v = exVolume(e); volume += v; sets += setsOf(e); reps += repsOf(e);
        const m = muscleOf(e.name); muscleVol[m] = (muscleVol[m] || 0) + v;
        const sp = splitOf(e.name); if (sp) split[sp] += setsOf(e);
        const key = String(e.name).trim().toLowerCase();
        best[key] = Math.max(best[key] || 0, maxWeight(e));
        if (!seen.has(key)) { seen.add(key); exCount[key] = { name: String(e.name).trim(), n: (exCount[key]?.n || 0) + 1 }; }
      }
    }
    if (cas.length) {
      cardioDays.add(k); if (!exs.length) hours[d.getHours()]++;
      for (const c of cas) {
        const t = cardioType(c.type || c.name);
        const T = (types[t] = types[t] || { days: new Set(), n: 0, min: 0, minN: 0, mi: 0, miN: 0, longest: 0, paceMin: 0, paceMi: 0, bestPace: 0, hours: Array(24).fill(0), entries: [] });
        T.days.add(k); T.n++; T.hours[d.getHours()]++;
        const mn = n0(c.duration); if (mn > 0) { T.min += mn; T.minN++; cardioMin += mn; }
        const mi = miles(c); if (mi > 0) { T.mi += mi; T.miN++; T.longest = Math.max(T.longest, mi); T.entries.push({ t: d, mi }); }
        if (mn > 0 && mi >= 0.25) { T.paceMin += mn; T.paceMi += mi; const p = mn / mi; if (!T.bestPace || p < T.bestPace) T.bestPace = p; }
      }
    }
  }
  // Longest run of back-to-back cardio days.
  let streak = 0, run = 0;
  for (let d = new Date(start); d < end; d = addDays(d, 1)) { if (cardioDays.has(dkey(d))) { run++; streak = Math.max(streak, run); } else run = 0; }
  const topOf = (h: number[]) => (h.some((x) => x > 0) ? h.indexOf(Math.max(...h)) : -1);
  return {
    logs, liftDays, cardioDays, volume, sets, reps, durs, cardioMin, streak, best, split, weekdays,
    topHour: topOf(hours),
    muscles: Object.entries(muscleVol).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]),
    topExercises: Object.values(exCount).sort((a, b) => b.n - a.n).slice(0, 5),
    types: Object.entries(types).sort((a, b) => b[1].n - a[1].n).map(([t, T]) => [t, { ...T, topHour: topOf(T.hours) }] as const),
    totalMiles: Object.values(types).reduce((a, t) => a + t.mi, 0),
  };
}

// ── small pieces ────────────────────────────────────────────────────────────
function Delta({ cur, prev, pct = false, unit = "", invert = false }: { cur: number; prev: number; pct?: boolean; unit?: string; invert?: boolean }) {
  if (!prev && !cur) return null;
  if (!prev) return <div style={{ fontSize: 11.5, color: C.liftText, fontWeight: 700 }}>new this period</div>;
  const diff = cur - prev;
  if (Math.abs(diff) < 0.05) return <div style={{ fontSize: 11.5, color: C.dim }}>same as before</div>;
  const good = invert ? diff < 0 : diff > 0;
  const txt = pct ? `${Math.round(Math.abs(diff / prev) * 100)}%` : `${round1(Math.abs(diff))}${unit}`;
  return <div style={{ fontSize: 11.5, color: good ? C.liftText : "#F09595", fontWeight: 700 }}>{diff > 0 ? "↑" : "↓"} {txt}</div>;
}
function Bars({ data, color, fmt }: { data: { label: string; v: number; future?: boolean }[]; color: string; fmt: (v: number) => string }) {
  const max = Math.max(1, ...data.map((d) => d.v));
  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 5, height: 90 }}>
        {data.map((d, i) => (
          <div key={i} title={`${d.label}: ${fmt(d.v)}`} style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "flex-end", height: "100%" }}>
            {d.v > 0 && <div style={{ fontSize: 9.5, color: C.sub, textAlign: "center", marginBottom: 2, whiteSpace: "nowrap", overflow: "hidden" }}>{fmt(d.v)}</div>}
            <div style={{ height: `${d.v > 0 ? Math.max(4, (d.v / max) * 72) : 3}px`, background: d.v > 0 ? color : C.cell, borderRadius: "4px 4px 0 0", opacity: d.future ? 0.35 : 1 }} />
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 5, marginTop: 4 }}>
        {data.map((d, i) => <div key={i} style={{ flex: 1, fontSize: 9.5, color: C.dim, textAlign: "center", whiteSpace: "nowrap", overflow: "hidden" }}>{d.label}</div>)}
      </div>
    </div>
  );
}
const short = (n: number) => (n >= 10000 ? `${round1(n / 1000)}k` : fmtNum(n));
const prevName = (mode: Mode, start: Date) => {
  if (mode === "week") return "last week";
  if (mode === "month") return new Date(start.getFullYear(), start.getMonth() - 1, 1).toLocaleDateString("en-US", { month: "long" });
  return String(start.getFullYear() - 1);
};

// ── page ────────────────────────────────────────────────────────────────────
export default function WorkoutStats({ userId }: { userId: string }) {
  const [mode, setMode] = useState<Mode>("month");
  const [offset, setOffset] = useState(0);
  const [logs, setLogs] = useState<any[] | null>(null);
  const [prs, setPrs] = useState<any[]>([]);
  const [showPRs, setShowPRs] = useState(false);
  const { start, end } = useMemo(() => periodOf(mode, offset), [mode, offset]);
  const prev = useMemo(() => periodOf(mode, offset + 1), [mode, offset]);

  useEffect(() => {
    let alive = true;
    setLogs(null);
    // Previous period too (for ↑/↓), and at least 90 days back for "muscle freshness".
    const from = new Date(Math.min(prev.start.getTime(), Date.now() - 90 * 86400000));
    (async () => {
      const [l, p] = await Promise.all([
        supabase.from("activity_logs").select("id,logged_at,exercises,cardio,workout_duration_min")
          .eq("user_id", userId).eq("log_type", "workout").gte("logged_at", from.toISOString()).lt("logged_at", end.toISOString())
          .order("logged_at", { ascending: true }).limit(4000),
        supabase.from("personal_records").select("exercise_name,weight,reps,logged_at")
          .eq("user_id", userId).gte("logged_at", start.toISOString()).lt("logged_at", end.toISOString()),
      ]);
      if (!alive) return;
      setLogs((l as any).data || []);
      setPrs((p as any).data || []);
    })();
    return () => { alive = false; };
  }, [userId, start, end, prev]);

  const s = useMemo(() => {
    if (!logs) return null;
    const cur = analyze(logs, start, end);
    const old = analyze(logs, prev.start, prev.end);
    const now = new Date();
    const until = end < now ? end : now;
    const elapsedDays = Math.max(1, Math.ceil((until.getTime() - start.getTime()) / 86400000));
    const weeks = Math.max(1, elapsedDays / 7);
    const months = mode === "year" ? Math.max(1, until.getFullYear() === start.getFullYear() ? until.getMonth() + 1 : 12) : 1;

    const bestPRs: Record<string, any> = {};
    for (const p of prs) {
      const k = String(p.exercise_name || "").toLowerCase();
      if (k && (!bestPRs[k] || n0(p.weight) > n0(bestPRs[k].weight))) bestPRs[k] = p;
    }
    // Top lifts: most-done weighted exercises, best weight now vs before.
    const topLifts = cur.topExercises
      .map((e) => { const k = e.name.toLowerCase(); return { name: e.name, now: cur.best[k] || 0, before: old.best[k] || 0 }; })
      .filter((x) => x.now > 0).slice(0, 5);
    // Days since each muscle was trained (only meaningful when looking at the current period).
    const fresh: { m: string; days: number | null }[] = [];
    if (offset === 0) {
      const last: Record<string, Date> = {};
      for (const l of logs) for (const e of Array.isArray(l.exercises) ? l.exercises : []) {
        if (!e?.name) continue; const m = muscleOf(e.name); if (m === "Other") continue;
        const t = new Date(l.logged_at); if (!last[m] || t > last[m]) last[m] = t;
      }
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      for (const [m] of MUSCLES) {
        const t = last[m];
        fresh.push({ m, days: t ? Math.round((today.getTime() - new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime()) / 86400000) : null });
      }
      fresh.sort((a, b) => (a.days ?? 999) - (b.days ?? 999));
    }
    const buckets = bucketsOf(mode, start, end);
    const sum = (from: Date, to: Date, f: (l: any) => number) => cur.logs.filter((l) => { const t = new Date(l.logged_at); return t >= from && t < to; }).reduce((a, l) => a + f(l), 0);
    const volBars = buckets.map((b) => ({ label: b.label, future: b.from > now, v: sum(b.from, b.to, (l) => (Array.isArray(l.exercises) ? l.exercises : []).reduce((a: number, e: any) => a + exVolume(e), 0)) }));
    const typeBars = (type: string) => buckets.map((b) => ({ label: b.label, future: b.from > now, v: round1(sum(b.from, b.to, (l) => (Array.isArray(l.cardio) ? l.cardio : []).filter((c: any) => cardioType(c.type || c.name) === type).reduce((a: number, c: any) => a + miles(c), 0))) }));
    const oldTypes = Object.fromEntries(old.types);
    return { cur, old, weeks, months, prs: Object.values(bestPRs).sort((a: any, b: any) => n0(b.weight) - n0(a.weight)), topLifts, fresh, volBars, typeBars, oldTypes };
  }, [logs, prs, start, end, prev, mode, offset]);

  const perLabel = mode === "year" ? "per month" : "per week";
  const per = (days: number) => (mode === "year" ? round1(days / (s?.months || 1)) : round1(days / (s?.weeks || 1)));
  const periodWord = mode === "week" ? "this week" : mode === "month" ? "this month" : "this year";
  const barWord = mode === "week" ? "day" : mode === "month" ? "week" : "month";
  const vsWord = `vs ${prevName(mode, start)}`;

  const pill = (on: boolean): React.CSSProperties => ({
    padding: "6px 14px", borderRadius: 20, border: `1px solid ${on ? C.lift : C.border}`, background: on ? "#1F5F3F" : "transparent",
    color: on ? "#fff" : C.sub, fontWeight: 800, fontSize: 12, cursor: "pointer", fontFamily: "inherit",
  });
  const arrow = (dis: boolean): React.CSSProperties => ({
    width: 32, height: 32, borderRadius: 10, border: `1px solid ${C.border}`, background: "transparent", color: dis ? "#333" : C.text,
    fontSize: 16, fontWeight: 900, cursor: dis ? "default" : "pointer",
  });
  const h3: React.CSSProperties = { fontWeight: 900, fontSize: 14, marginBottom: 10, display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 };
  const rowS: React.CSSProperties = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "7px 0", borderTop: `1px solid ${C.border}`, fontSize: 13.5 };

  return (
    <div>
      <style>{`
        .ws-split{display:flex;gap:18px;align-items:flex-start}
        .ws-split > .ws-stats{flex:1;min-width:0;display:grid;grid-template-columns:1fr 1fr;gap:14px 12px}
        .ws-split.ws-col{flex-direction:column}
        .ws-split.ws-col > .ws-stats{width:100%;grid-template-columns:repeat(4,1fr)}
        .ws-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
        .ws-four{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
        @media (max-width: 640px){
          .ws-split{flex-direction:column}
          .ws-split > .ws-stats, .ws-split.ws-col > .ws-stats{width:100%;grid-template-columns:1fr 1fr}
          .ws-two{grid-template-columns:1fr}
          .ws-four{grid-template-columns:1fr 1fr}
        }
      `}</style>

      {/* Period picker */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
        {(["week", "month", "year"] as Mode[]).map((m) => (
          <button key={m} type="button" style={pill(mode === m)} onClick={() => { setMode(m); setOffset(0); }}>{m[0].toUpperCase() + m.slice(1)}</button>
        ))}
        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
          <button type="button" aria-label="Previous" style={arrow(offset >= MAX_BACK[mode])} disabled={offset >= MAX_BACK[mode]} onClick={() => setOffset((o) => Math.min(MAX_BACK[mode], o + 1))}>‹</button>
          <div style={{ fontWeight: 900, fontSize: 14, minWidth: 120, textAlign: "center" }}>{periodLabel(mode, start, end)}</div>
          <button type="button" aria-label="Next" style={arrow(offset === 0)} disabled={offset === 0} onClick={() => setOffset((o) => Math.max(0, o - 1))}>›</button>
        </div>
      </div>

      {!s ? (
        <div style={{ textAlign: "center", color: C.sub, padding: 40 }}>Loading…</div>
      ) : (() => {
        const { cur, old } = s;
        const avgDur = cur.durs.length ? cur.durs.reduce((a, b) => a + b, 0) / cur.durs.length : 0;
        const oldDur = old.durs.length ? old.durs.reduce((a, b) => a + b, 0) / old.durs.length : 0;
        const splitTotal = cur.split.Push + cur.split.Pull + cur.split.Legs;
        const topDays = cur.weekdays.map((n, i) => ({ n, d: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i] })).filter((x) => x.n > 0).sort((a, b) => b.n - a.n).slice(0, 2).map((x) => x.d);
        return (<>
        {/* ═══ LIFTING ═══ */}
        <Section icon="🏋️" title="Lifting" />
        <div style={card}>
          <div className={`ws-split${mode === "year" ? " ws-col" : ""}`}>
            <Calendar mode={mode} start={start} days={cur.liftDays} color={C.lift} />
            <div className="ws-stats">
              <div><Stat label="Days lifted" value={cur.liftDays.size} color={C.liftText} /><Delta cur={cur.liftDays.size} prev={old.liftDays.size} /></div>
              <Stat label={`Avg ${perLabel}`} value={per(cur.liftDays.size)} />
              <div><Stat label="Total volume" value={cur.volume > 0 ? `${fmtNum(cur.volume)} lb` : "—"} /><Delta cur={cur.volume} prev={old.volume} pct /></div>
              <Stat label="Usually trains" value={cur.topHour >= 0 ? hourLabel(cur.topHour) : "—"} sub={cur.topHour >= 0 ? "based on when you log" : undefined} />
            </div>
          </div>
        </div>

        {cur.liftDays.size === 0 ? <Empty text={`No lifting logged ${periodWord}.`} /> : (<>
          <div style={card}>
            <div style={h3}><span>Compared to {prevName(mode, start)}</span></div>
            <div className="ws-four">
              <div><Stat label="Sets" value={fmtNum(cur.sets)} /><Delta cur={cur.sets} prev={old.sets} pct /></div>
              <div><Stat label="Reps" value={fmtNum(cur.reps)} /><Delta cur={cur.reps} prev={old.reps} pct /></div>
              <div><Stat label="Avg session" value={avgDur ? `${Math.round(avgDur)} min` : "—"} sub={cur.durs.length ? `longest ${Math.round(Math.max(...cur.durs))} min` : undefined} />{avgDur > 0 && <Delta cur={avgDur} prev={oldDur} unit=" min" />}</div>
              <div><Stat label="Exercises" value={Object.keys(cur.best).length} sub="different moves" /></div>
            </div>
          </div>

          <div style={card}>
            <div style={h3}><span>Volume per {barWord}</span><span style={{ fontSize: 11.5, color: C.dim, fontWeight: 600 }}>lb lifted</span></div>
            <Bars data={s.volBars} color={C.lift} fmt={short} />
          </div>

          <div style={card}>
            <button type="button" onClick={() => setShowPRs((v) => !v)}
              style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", background: "none", border: "none", color: C.text, padding: 0, fontSize: 14, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
              <span>🏆 PRs {periodWord} ({s.prs.length})</span><span style={{ color: C.sub }}>{showPRs ? "▴" : "▾"}</span>
            </button>
            {showPRs && (
              <div style={{ marginTop: 8 }}>
                {s.prs.length === 0 ? <div style={{ fontSize: 13, color: C.sub }}>No new PRs {periodWord}.</div> : s.prs.map((p: any, i: number) => (
                  <div key={i} style={rowS}>
                    <span>{p.exercise_name}</span>
                    <span style={{ color: C.gold, fontWeight: 800 }}>{n0(p.weight) ? `${fmtNum(n0(p.weight))} lb` : "BW"}{p.reps ? ` × ${p.reps}` : ""} <span style={{ color: C.dim, fontWeight: 500, fontSize: 11.5 }}>· {new Date(p.logged_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span></span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="ws-two">
            <div style={card}>
              <div style={h3}><span>Top lifts progress</span><span style={{ fontSize: 11, color: C.dim, fontWeight: 600 }}>best weight {vsWord}</span></div>
              {s.topLifts.length === 0 ? <div style={{ fontSize: 13, color: C.sub }}>Add weights to your sets to track progress.</div> : s.topLifts.map((x) => {
                const d = x.now - x.before;
                return (
                  <div key={x.name} style={rowS}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.name}</span>
                    <span style={{ flexShrink: 0, fontWeight: 800 }}>{fmtNum(x.now)} lb{" "}
                      <span style={{ fontSize: 12, color: !x.before ? C.dim : d > 0 ? C.liftText : d < 0 ? "#F09595" : C.dim }}>{!x.before ? "new" : d > 0 ? `+${fmtNum(d)}` : d < 0 ? `−${fmtNum(-d)}` : "same"}</span>
                    </span>
                  </div>
                );
              })}
            </div>
            {offset === 0 ? (
              <div style={card}>
                <div style={h3}><span>Muscle freshness</span><span style={{ fontSize: 11, color: C.dim, fontWeight: 600 }}>days since trained</span></div>
                {s.fresh.map((f) => (
                  <div key={f.m} style={rowS}>
                    <span>{f.m}</span>
                    <span style={{ fontWeight: 700, color: f.days == null || f.days >= 14 ? "#F09595" : f.days <= 3 ? C.liftText : C.sub }}>
                      {f.days == null ? "90+ days" : f.days === 0 ? "Today" : f.days === 1 ? "Yesterday" : `${f.days} days ago`}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={card}>
                <div style={h3}><span>Most done exercises</span></div>
                {cur.topExercises.map((e) => <div key={e.name} style={rowS}><span>{e.name}</span><span style={{ color: C.sub }}>{e.n} session{e.n === 1 ? "" : "s"}</span></div>)}
              </div>
            )}
          </div>

          <div className="ws-two">
            <div style={card}>
              <div style={h3}><span>Volume by muscle group</span></div>
              {cur.muscles.length === 0 ? <div style={{ fontSize: 13, color: C.sub }}>Add weights to your sets to see volume.</div> : cur.muscles.map(([m, v]) => (
                <div key={m} style={{ marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span>{m}</span><span style={{ color: C.sub }}>{fmtNum(v)} lb</span></div>
                  <div style={{ height: 8, borderRadius: 4, background: C.cell, overflow: "hidden", marginTop: 3 }}><div style={{ height: "100%", width: `${Math.max(3, (v / cur.muscles[0][1]) * 100)}%`, background: C.lift }} /></div>
                </div>
              ))}
            </div>
            {offset === 0 ? (
              <div style={card}>
                <div style={h3}><span>Most done exercises</span></div>
                {cur.topExercises.map((e) => (
                  <div key={e.name} style={rowS}>
                    <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{e.name}</span>
                    <span style={{ color: C.sub, flexShrink: 0 }}>{e.n} session{e.n === 1 ? "" : "s"}</span>
                  </div>
                ))}
              </div>
            ) : <div />}
          </div>

          {splitTotal > 0 && (
            <div style={card}>
              <div style={h3}><span>Training split</span><span style={{ fontSize: 11, color: C.dim, fontWeight: 600 }}>by sets</span></div>
              <div style={{ display: "flex", height: 14, borderRadius: 7, overflow: "hidden" }}>
                {([["Push", C.lift], ["Pull", C.cardio], ["Legs", C.gold]] as const).map(([k, col]) => cur.split[k] > 0 && <div key={k} style={{ width: `${(cur.split[k] / splitTotal) * 100}%`, background: col }} />)}
              </div>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 8, fontSize: 13 }}>
                {([["Push", C.lift], ["Pull", C.cardio], ["Legs", C.gold]] as const).map(([k, col]) => (
                  <span key={k}><span style={{ display: "inline-block", width: 9, height: 9, borderRadius: 3, background: col, marginRight: 5 }} />{k} {Math.round((cur.split[k] / splitTotal) * 100)}%</span>
                ))}
              </div>
              {topDays.length > 0 && <div style={{ fontSize: 12.5, color: C.sub, marginTop: 6 }}>You lift most on {topDays.join(" and ")}.</div>}
            </div>
          )}
        </>)}

        {/* ═══ CARDIO ═══ */}
        <Section icon="🏃" title="Cardio" />
        <div style={card}>
          <div className={`ws-split${mode === "year" ? " ws-col" : ""}`}>
            <Calendar mode={mode} start={start} days={cur.cardioDays} color={C.cardio} />
            <div className="ws-stats">
              <div><Stat label="Days of cardio" value={cur.cardioDays.size} color={C.cardioText} /><Delta cur={cur.cardioDays.size} prev={old.cardioDays.size} /></div>
              <Stat label={`Avg ${perLabel}`} value={per(cur.cardioDays.size)} />
              <div><Stat label="Total distance" value={cur.totalMiles > 0 ? `${round1(cur.totalMiles)} mi` : "—"} /><Delta cur={cur.totalMiles} prev={old.totalMiles} pct /></div>
              <div><Stat label="Total time" value={cur.cardioMin > 0 ? fmtDur(cur.cardioMin) : "—"} /><Delta cur={cur.cardioMin} prev={old.cardioMin} pct /></div>
              <Stat label="Longest streak" value={cur.streak ? `${cur.streak} day${cur.streak === 1 ? "" : "s"}` : "—"} sub={cur.streak > 1 ? "in a row" : undefined} />
            </div>
          </div>
        </div>

        {cur.types.length === 0 ? <Empty text={`No cardio logged ${periodWord}.`} /> : (
          <div className="ws-two">
            {cur.types.map(([t, T]) => {
              const O = s.oldTypes[t];
              const pace = PACE_TYPES.includes(t) && T.paceMi ? T.paceMin / T.paceMi : 0;
              const oldPace = O && PACE_TYPES.includes(t) && O.paceMi ? O.paceMin / O.paceMi : 0;
              const mph = t === "Cycling" && T.paceMi ? T.paceMi / (T.paceMin / 60) : 0;
              const bars = s.typeBars(t);
              return (
                <div key={t} style={card}>
                  <div style={{ fontWeight: 900, fontSize: 14, marginBottom: 8 }}>{cardioEmoji(t)} {t} · {T.n} time{T.n === 1 ? "" : "s"}</div>
                  <Calendar mode={mode} start={start} days={T.days} color={C.cardio} small />
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 12px", marginTop: 12 }}>
                    <Stat label="Avg time" value={T.minN ? `${Math.round(T.min / T.minN)} min` : "—"} />
                    <Stat label="Avg distance" value={T.miN ? `${round1(T.mi / T.miN)} mi` : "—"} />
                    <Stat label={mode === "year" ? "Avg per month" : mode === "month" ? "Times this month" : "Times this week"} value={mode === "year" ? round1(T.n / s.months) : T.n} />
                    <Stat label="Longest" value={T.longest ? `${round1(T.longest)} mi` : "—"} />
                    <div><Stat label="Total distance" value={T.mi ? `${round1(T.mi)} mi` : "—"} />{O && T.mi > 0 && <Delta cur={T.mi} prev={O.mi} pct />}</div>
                    <Stat label="Usually" value={T.topHour >= 0 ? hourLabel(T.topHour) : "—"} />
                    {pace > 0 && <div><Stat label="Avg pace" value={`${fmtPace(pace)} /mi`} />{oldPace > 0 && <Delta cur={pace} prev={oldPace} invert unit=" min/mi" />}</div>}
                    {pace > 0 && T.bestPace > 0 && <Stat label="Best pace" value={`${fmtPace(T.bestPace)} /mi`} />}
                    {mph > 0 && <Stat label="Avg speed" value={`${round1(mph)} mph`} />}
                  </div>
                  {bars.some((b) => b.v > 0) && (
                    <div style={{ marginTop: 14 }}>
                      <div style={{ fontSize: 10.5, color: C.sub, fontWeight: 800, letterSpacing: 0.5, marginBottom: 4 }}>MILES PER {barWord.toUpperCase()}</div>
                      <Bars data={bars} color={C.cardio} fmt={(v) => String(round1(v))} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        </>);
      })()}
    </div>
  );
}
