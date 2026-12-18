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
function Calendar({ mode, start, days, color, small }: { mode: Mode; start: Date; days: Set<string>; color: string; small?: boolean }) {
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

// ── page ────────────────────────────────────────────────────────────────────
export default function WorkoutStats({ userId }: { userId: string }) {
  const [mode, setMode] = useState<Mode>("month");
  const [offset, setOffset] = useState(0);
  const [logs, setLogs] = useState<any[] | null>(null);
  const [prs, setPrs] = useState<any[]>([]);
  const [showPRs, setShowPRs] = useState(false);
  const { start, end } = useMemo(() => periodOf(mode, offset), [mode, offset]);

  useEffect(() => {
    let alive = true;
    setLogs(null);
    (async () => {
      const [l, p] = await Promise.all([
        supabase.from("activity_logs").select("id,logged_at,exercises,cardio,workout_duration_min")
          .eq("user_id", userId).eq("log_type", "workout").gte("logged_at", start.toISOString()).lt("logged_at", end.toISOString())
          .order("logged_at", { ascending: true }).limit(2000),
        supabase.from("personal_records").select("exercise_name,weight,reps,logged_at")
          .eq("user_id", userId).gte("logged_at", start.toISOString()).lt("logged_at", end.toISOString()),
      ]);
      if (!alive) return;
      setLogs((l as any).data || []);
      setPrs((p as any).data || []);
    })();
    return () => { alive = false; };
  }, [userId, start, end]);

  const s = useMemo(() => {
    if (!logs) return null;
    const liftDays = new Set<string>(), cardioDays = new Set<string>();
    const hours: number[] = Array(24).fill(0);
    const muscleVol: Record<string, number> = {};
    const exCount: Record<string, { name: string; n: number }> = {};
    let volume = 0;
    const types: Record<string, { days: Set<string>; n: number; min: number; minN: number; mi: number; miN: number; longest: number }> = {};

    for (const l of logs) {
      const d = new Date(l.logged_at); const k = dkey(d);
      const exs = (Array.isArray(l.exercises) ? l.exercises : []).filter((e: any) => e?.name);
      const cas = (Array.isArray(l.cardio) ? l.cardio : []).filter((c: any) => c && (c.type || c.name));
      if (exs.length) {
        liftDays.add(k); hours[d.getHours()]++;
        const seen = new Set<string>();
        for (const e of exs) {
          const v = exVolume(e); volume += v;
          const m = muscleOf(e.name); muscleVol[m] = (muscleVol[m] || 0) + v;
          const key = String(e.name).trim().toLowerCase();
          if (!seen.has(key)) { seen.add(key); exCount[key] = { name: String(e.name).trim(), n: (exCount[key]?.n || 0) + 1 }; }
        }
      }
      if (cas.length) {
        cardioDays.add(k); if (!exs.length) hours[d.getHours()]++;
        for (const c of cas) {
          const t = cardioType(c.type || c.name);
          const T = (types[t] = types[t] || { days: new Set(), n: 0, min: 0, minN: 0, mi: 0, miN: 0, longest: 0 });
          T.days.add(k); T.n++;
          const mn = n0(c.duration); if (mn > 0) { T.min += mn; T.minN++; }
          const mi = miles(c); if (mi > 0) { T.mi += mi; T.miN++; T.longest = Math.max(T.longest, mi); }
        }
      }
    }
    // How many weeks/months of this period have happened so far.
    const now = new Date();
    const until = end < now ? end : now;
    const elapsedDays = Math.max(1, Math.ceil((until.getTime() - start.getTime()) / 86400000));
    const weeks = Math.max(1, elapsedDays / 7);
    const months = mode === "year" ? Math.max(1, (until.getFullYear() === start.getFullYear() ? until.getMonth() + 1 : 12)) : 1;
    const topHour = hours.some((h) => h > 0) ? hours.indexOf(Math.max(...hours)) : -1;

    const bestPRs: Record<string, any> = {};
    for (const p of prs) {
      const k = String(p.exercise_name || "").toLowerCase();
      if (!k) continue;
      if (!bestPRs[k] || n0(p.weight) > n0(bestPRs[k].weight)) bestPRs[k] = p;
    }
    return {
      liftDays, cardioDays, volume, weeks, months, topHour,
      muscles: Object.entries(muscleVol).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]),
      topExercises: Object.values(exCount).sort((a, b) => b.n - a.n).slice(0, 5),
      types: Object.entries(types).sort((a, b) => b[1].n - a[1].n),
      totalMiles: Object.values(types).reduce((a, t) => a + t.mi, 0),
      prs: Object.values(bestPRs).sort((a: any, b: any) => n0(b.weight) - n0(a.weight)),
    };
  }, [logs, prs, start, end, mode]);

  const perLabel = mode === "year" ? "per month" : "per week";
  const per = (days: number) => (mode === "year" ? round1(days / (s?.months || 1)) : round1(days / (s?.weeks || 1)));
  const periodWord = mode === "week" ? "this week" : mode === "month" ? "this month" : "this year";

  const pill = (on: boolean): React.CSSProperties => ({
    padding: "6px 14px", borderRadius: 20, border: `1px solid ${on ? C.lift : C.border}`, background: on ? "#1F5F3F" : "transparent",
    color: on ? "#fff" : C.sub, fontWeight: 800, fontSize: 12, cursor: "pointer", fontFamily: "inherit",
  });
  const arrow = (dis: boolean): React.CSSProperties => ({
    width: 32, height: 32, borderRadius: 10, border: `1px solid ${C.border}`, background: "transparent", color: dis ? "#333" : C.text,
    fontSize: 16, fontWeight: 900, cursor: dis ? "default" : "pointer",
  });

  return (
    <div>
      <style>{`
        .ws-split{display:flex;gap:18px;align-items:flex-start}
        .ws-split > .ws-stats{flex:1;min-width:0;display:grid;grid-template-columns:1fr 1fr;gap:14px 12px}
        .ws-two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
        @media (max-width: 640px){
          .ws-split{flex-direction:column}
          .ws-split > .ws-stats{width:100%}
          .ws-two{grid-template-columns:1fr}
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
      ) : (<>
        {/* ═══ LIFTING ═══ */}
        <Section icon="🏋️" title="Lifting" />
        <div style={card}>
          <div className="ws-split" style={mode === "year" ? { flexDirection: "column" } : undefined}>
            <Calendar mode={mode} start={start} days={s.liftDays} color={C.lift} />
            <div className="ws-stats">
              <Stat label="Days lifted" value={s.liftDays.size} color={C.liftText} />
              <Stat label={`Avg ${perLabel}`} value={per(s.liftDays.size)} />
              <Stat label="Total volume" value={s.volume > 0 ? `${fmtNum(s.volume)} lb` : "—"} />
              <Stat label="Usually trains" value={s.topHour >= 0 ? hourLabel(s.topHour) : "—"} sub={s.topHour >= 0 ? "based on when you log" : undefined} />
            </div>
          </div>
        </div>

        {s.liftDays.size === 0 ? <Empty text={`No lifting logged ${periodWord}.`} /> : (<>
          <div style={card}>
            <button type="button" onClick={() => setShowPRs((v) => !v)}
              style={{ width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", background: "none", border: "none", color: C.text, padding: 0, fontSize: 14, fontWeight: 900, cursor: "pointer", fontFamily: "inherit" }}>
              <span>🏆 PRs {periodWord} ({s.prs.length})</span><span style={{ color: C.sub }}>{showPRs ? "▴" : "▾"}</span>
            </button>
            {showPRs && (
              <div style={{ marginTop: 8 }}>
                {s.prs.length === 0 ? <div style={{ fontSize: 13, color: C.sub }}>No new PRs {periodWord}.</div> : s.prs.map((p: any, i: number) => (
                  <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderTop: `1px solid ${C.border}`, fontSize: 13.5 }}>
                    <span>{p.exercise_name}</span>
                    <span style={{ color: C.gold, fontWeight: 800 }}>{n0(p.weight) ? `${fmtNum(n0(p.weight))} lb` : "BW"}{p.reps ? ` × ${p.reps}` : ""} <span style={{ color: C.dim, fontWeight: 500, fontSize: 11.5 }}>· {new Date(p.logged_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span></span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="ws-two">
            <div style={card}>
              <div style={{ fontWeight: 900, fontSize: 14, marginBottom: 8 }}>Volume by muscle group</div>
              {s.muscles.length === 0 ? <div style={{ fontSize: 13, color: C.sub }}>Add weights to your sets to see volume.</div> : s.muscles.map(([m, v]) => (
                <div key={m} style={{ marginBottom: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}><span>{m}</span><span style={{ color: C.sub }}>{fmtNum(v)} lb</span></div>
                  <div style={{ height: 8, borderRadius: 4, background: C.cell, overflow: "hidden", marginTop: 3 }}><div style={{ height: "100%", width: `${Math.max(3, (v / s.muscles[0][1]) * 100)}%`, background: C.lift }} /></div>
                </div>
              ))}
            </div>
            <div style={card}>
              <div style={{ fontWeight: 900, fontSize: 14, marginBottom: 4 }}>Most done exercises</div>
              {s.topExercises.map((e) => (
                <div key={e.name} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderTop: `1px solid ${C.border}`, fontSize: 13.5 }}>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", marginRight: 8 }}>{e.name}</span>
                  <span style={{ color: C.sub, flexShrink: 0 }}>{e.n} session{e.n === 1 ? "" : "s"}</span>
                </div>
              ))}
            </div>
          </div>
        </>)}

        {/* ═══ CARDIO ═══ */}
        <Section icon="🏃" title="Cardio" />
        <div style={card}>
          <div className="ws-split" style={mode === "year" ? { flexDirection: "column" } : undefined}>
            <Calendar mode={mode} start={start} days={s.cardioDays} color={C.cardio} />
            <div className="ws-stats">
              <Stat label="Days of cardio" value={s.cardioDays.size} color={C.cardioText} />
              <Stat label={`Avg ${perLabel}`} value={per(s.cardioDays.size)} />
              <Stat label="Total distance" value={s.totalMiles > 0 ? `${round1(s.totalMiles)} mi` : "—"} />
            </div>
          </div>
        </div>

        {s.types.length === 0 ? <Empty text={`No cardio logged ${periodWord}.`} /> : (
          <div className="ws-two">
            {s.types.map(([t, T]) => (
              <div key={t} style={card}>
                <div style={{ fontWeight: 900, fontSize: 14, marginBottom: 8 }}>{cardioEmoji(t)} {t} · {T.n} time{T.n === 1 ? "" : "s"}</div>
                <Calendar mode={mode} start={start} days={T.days} color={C.cardio} small />
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 12px", marginTop: 12 }}>
                  <Stat label="Avg time" value={T.minN ? `${Math.round(T.min / T.minN)} min` : "—"} />
                  <Stat label="Avg distance" value={T.miN ? `${round1(T.mi / T.miN)} mi` : "—"} />
                  <Stat label={mode === "year" ? "Avg per month" : mode === "month" ? "Times this month" : "Times this week"} value={mode === "year" ? round1(T.n / s.months) : T.n} />
                  <Stat label="Longest" value={T.longest ? `${round1(T.longest)} mi` : "—"} />
                  <Stat label="Total distance" value={T.mi ? `${round1(T.mi)} mi` : "—"} />
                </div>
              </div>
            ))}
          </div>
        )}
      </>)}
    </div>
  );
}
