"use client";
// Stats → Body → Wellness: the top tiles (steps, active calories, recovery
// time), one tile per wellness activity with a Mon–Sun calendar, and the
// recent-logs chips. Steps / active calories come from Apple Health as
// daily rows — they're daily numbers, not sessions, so they're kept out of
// the activity tiles.

import { Calendar } from "@/components/WorkoutStats";

type Range = "1W" | "1M" | "1Y";
const C = { text: "#F0F0F0", sub: "#9CA3AF", dim: "#6B7280", card: "#111118", border: "#1E1E2E", cell: "#1A1F1C" };

const AUTO = new Set(["steps", "calories_burned", "active_calories"]);
export const isAutoWellness = (t: any) => AUTO.has(String(t || "").toLowerCase().trim());

function accentOf(t: string) {
  const s = t.toLowerCase();
  if (s.includes("cold") || s.includes("plunge") || s.includes("ice")) return "#378ADD";
  if (s.includes("sauna") || s.includes("hot")) return "#D85A30";
  if (s.includes("compression")) return "#7F77DD";
  if (s.includes("yoga") || s.includes("stretch") || s.includes("mobility")) return "#D4537E";
  if (s.includes("med") || s.includes("breath")) return "#1D9E75";
  if (s.includes("massage") || s.includes("foam")) return "#BA7517";
  if (s.includes("nap") || s.includes("sleep")) return "#534AB7";
  return "#4A9D6E";
}
const dkey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
// Health rows are stamped at noon UTC for their day — use that day as-is.
const dayOf = (l: any) => (l.external_source === "healthkit" ? String(l.logged_at).slice(0, 10) : dkey(new Date(l.logged_at)));
const n0 = (v: any) => { const n = parseFloat(String(v ?? "").replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? n : 0; };
const stepsOf = (l: any) => n0(l.steps) || n0(l.notes);
const calOf = (l: any) => n0(l.calories_burned) || n0(l.notes);
const fmtMin = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`);
function mondayOf(d: Date) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
function rangeStart(r: Range) {
  const now = new Date();
  if (r === "1W") return mondayOf(now);
  if (r === "1M") return new Date(now.getFullYear(), now.getMonth(), 1);
  return new Date(now.getFullYear(), 0, 1);
}
function lastLabel(iso: string) {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : `${days}d ago`;
}

const card: React.CSSProperties = { background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px" };
const lab: React.CSSProperties = { fontSize: 10.5, color: C.sub, fontWeight: 800, letterSpacing: 0.5, textTransform: "uppercase" };

/** Mon–Sun bars for this week. */
function WeekBars({ byDay, color }: { byDay: Record<string, number>; color: string }) {
  const mon = mondayOf(new Date());
  const today = dkey(new Date());
  const days = Array.from({ length: 7 }, (_, i) => { const d = new Date(mon); d.setDate(d.getDate() + i); return dkey(d); });
  const max = Math.max(1, ...days.map((k) => byDay[k] || 0));
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 3, marginTop: 8 }}>
      {days.map((k, i) => (
        <div key={k} style={{ textAlign: "center", fontSize: 9.5, color: C.dim }} title={byDay[k] ? `${k}: ${Math.round(byDay[k]).toLocaleString()}` : k}>
          {"MTWTFSS"[i]}
          <div style={{ height: 24, borderRadius: 4, background: C.cell, marginTop: 2, position: "relative", overflow: "hidden", opacity: k > today ? 0.4 : 1 }}>
            {byDay[k] > 0 && <div style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: `${Math.max(8, (byDay[k] / max) * 100)}%`, background: color }} />}
          </div>
        </div>
      ))}
    </div>
  );
}

export default function WellnessBreakdown({ logs, range, emoji }: { logs: any[]; range: Range; emoji: (t: string) => string }) {
  const start = rangeStart(range);
  const mode = range === "1W" ? "week" : range === "1M" ? "month" : "year";

  const steps: Record<string, number> = {}, cal: Record<string, number> = {};
  const types: Record<string, { n: number; total: number; longest: number; last: string; days: Set<string> }> = {};
  for (const l of logs) {
    const t = String(l.wellness_type || "").toLowerCase().trim();
    if (t === "steps") { steps[dayOf(l)] = Math.max(steps[dayOf(l)] || 0, stepsOf(l)); continue; }
    if (AUTO.has(t)) { cal[dayOf(l)] = Math.max(cal[dayOf(l)] || 0, calOf(l)); continue; }
    const name = l.wellness_type || "Wellness";
    const T = (types[name] = types[name] || { n: 0, total: 0, longest: 0, last: "", days: new Set() });
    const m = n0(l.wellness_duration_min);
    T.n++; T.total += m; T.longest = Math.max(T.longest, m); T.days.add(dayOf(l));
    if (l.logged_at > T.last) T.last = l.logged_at;
  }
  const avg = (o: Record<string, number>) => { const v = Object.values(o).filter((x) => x > 0); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : 0; };
  const list = Object.entries(types).sort((a, b) => b[1].n - a[1].n);
  const sessions = list.reduce((a, [, T]) => a + T.n, 0);
  const minutes = list.reduce((a, [, T]) => a + T.total, 0);

  // Recent: sessions as-is; steps + calories for the same day merged into one chip.
  const recent: { at: string; icon: string; text: string; color: string }[] = [];
  const healthDays = new Set([...Object.keys(steps), ...Object.keys(cal)]);
  healthDays.forEach((k) => {
    const parts = [steps[k] ? `${Math.round(steps[k]).toLocaleString()} steps` : "", cal[k] ? `${Math.round(cal[k])} active cal` : ""].filter(Boolean);
    recent.push({ at: `${k}T12:00:00`, icon: "👟", text: parts.join(" · "), color: "#F472B6" });
  });
  for (const l of logs) {
    if (isAutoWellness(l.wellness_type)) continue;
    const m = n0(l.wellness_duration_min);
    recent.push({ at: l.logged_at, icon: emoji(l.wellness_type || ""), text: `${l.wellness_type || "Wellness"}${m ? ` · ${Math.round(m)}m` : ""}`, color: accentOf(l.wellness_type || "") });
  }
  recent.sort((a, b) => (a.at < b.at ? 1 : -1));

  const tile = (label: string, value: string, extra: React.ReactNode) => (
    <div style={card}>
      <div style={lab}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 900, color: C.text, marginTop: 2 }}>{value}</div>
      {extra}
    </div>
  );

  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 8 }}>
        {Object.keys(steps).length > 0 && tile("Steps / day", avg(steps).toLocaleString(), <WeekBars byDay={steps} color="#4A9D6E" />)}
        {Object.keys(cal).length > 0 && tile("Active cal / day", avg(cal).toLocaleString(), <WeekBars byDay={cal} color="#D85A30" />)}
        {tile("Recovery time", minutes > 0 ? fmtMin(minutes) : "—", <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>{sessions} session{sessions === 1 ? "" : "s"} {range === "1W" ? "this week" : range === "1M" ? "this month" : "this year"}</div>)}
      </div>

      {list.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${mode === "year" ? 280 : 210}px, 1fr))`, gap: 8, marginTop: 8 }}>
          {list.map(([name, T]) => {
            const col = accentOf(name);
            return (
              <div key={name} style={card}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span style={{ width: 32, height: 32, borderRadius: 9, background: `${col}2E`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17 }}>{emoji(name)}</span>
                  <span style={{ fontSize: 11.5, color: C.sub }}>Last: {lastLabel(T.last)}</span>
                </div>
                <div style={{ fontWeight: 800, fontSize: 14, marginTop: 8 }}>{name}</div>
                <div style={{ fontSize: 22, fontWeight: 900 }}>{T.n}×</div>
                <div style={{ fontSize: 12, color: C.sub }}>
                  {T.total > 0 ? [`${fmtMin(T.total)} total`, `avg ${fmtMin(T.total / T.n)}`, T.n > 1 ? `longest ${fmtMin(T.longest)}` : ""].filter(Boolean).join(" · ") : "No times logged"}
                </div>
                <div style={{ marginTop: 10 }}>
                  <Calendar mode={mode} start={start} days={T.days} color={col} small />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {recent.length > 0 && (
        <div style={{ ...card, marginTop: 8 }}>
          <div style={{ fontWeight: 900, fontSize: 14, marginBottom: 8 }}>Recent</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {recent.slice(0, 12).map((r, i) => (
              <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "5px 11px", borderRadius: 16, background: `${r.color}1F`, border: `1px solid ${r.color}40`, fontSize: 12.5, color: C.text }}>
                <span>{r.icon}</span>{r.text}
                <span style={{ color: C.sub }}>· {new Date(r.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
