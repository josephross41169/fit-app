"use client";
// ─── Sleep: day section in the Activity Log + full Sleep screen ─────────────
// Only shows when a device sent sleep (Garmin / WHOOP / Apple Watch).

import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "@/lib/supabase";
import {
  bestPerNight, bedMinutes, fmtClock, fmtDur, sleepScore, SLEEP_GOAL_MIN, SLEEP_SOURCE_NAMES,
  STAGE_COLORS, STAGE_LABELS, type SleepNight, type SleepStage,
} from "@/lib/sleep";

const G = { bg: "#0E1311", card: "#161D19", border: "#1E3D34", line: "#22302A", accent: "#4A9D6E", light: "#7FBF98", green: "#1F5F3F", dim: "#2E6B4C", gold: "#F5A623", text: "#F0F0F0", sub: "#9CA3AF" };
const STAGES: SleepStage[] = ["awake", "rem", "light", "deep"];
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const fmtNight = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const addDays = (d: string, n: number) => { const x = new Date(d + "T12:00:00"); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };

function Ring({ score, size = 92 }: { score: number; size?: number }) {
  const c = 2 * Math.PI * 42;
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} style={{ flexShrink: 0 }} aria-label={`Sleep score ${score}`}>
      <circle cx="50" cy="50" r="42" fill="none" stroke={G.line} strokeWidth="9" />
      <circle cx="50" cy="50" r="42" fill="none" stroke={score >= 70 ? G.accent : score >= 50 ? G.gold : "#E0715A"} strokeWidth="9" strokeLinecap="round"
        strokeDasharray={`${(score / 100) * c} ${c}`} transform="rotate(-90 50 50)" />
      <text x="50" y={size < 60 ? 58 : 52} textAnchor="middle" fill={G.text} fontSize={size < 60 ? 30 : 26} fontWeight="700">{score}</text>
      {size >= 60 && <text x="50" y="67" textAnchor="middle" fill={G.sub} fontSize="10">score</text>}
    </svg>
  );
}

function StageBar({ n, height = 8 }: { n: SleepNight; height?: number }) {
  const parts = STAGES.map(s => ({ s, v: (n as any)[`${s}_min`] || 0 })).filter(p => p.v > 0);
  const total = parts.reduce((a, p) => a + p.v, 0);
  if (!total) return null;
  return (
    <div style={{ display: "flex", height, borderRadius: 99, overflow: "hidden", gap: 2 }}>
      {parts.map(p => <div key={p.s} style={{ width: `${(p.v / total) * 100}%`, background: STAGE_COLORS[p.s] }} />)}
    </div>
  );
}

/** Compact Sleep block inside a day of the Activity Log. */
export function SleepDaySection({ night, userId }: { night: SleepNight; userId: string }) {
  const [open, setOpen] = useState(false);
  const score = sleepScore(night);
  return (
    <>
      <button onClick={() => setOpen(true)} style={{ width: "100%", marginTop: 16, borderRadius: 18, border: `1px solid ${G.border}`, background: G.card, padding: "13px 16px", cursor: "pointer", textAlign: "left", color: G.text, display: "flex", flexDirection: "column", gap: 9 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span style={{ width: 32, height: 32, borderRadius: 10, background: "#1E2A4A", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17, flexShrink: 0 }}>🌙</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 900, fontSize: 17 }}>Sleep</div>
            <div style={{ fontSize: 13, color: G.sub }}>{fmtDur(night.total_min)}{night.start_at && night.end_at ? ` · ${fmtTime(night.start_at)} to ${fmtTime(night.end_at)}` : ""}</div>
          </div>
          <Ring score={score} size={44} />
          <span style={{ color: G.sub, fontSize: 18 }}>›</span>
        </div>
        <StageBar n={night} />
        <div style={{ fontSize: 11, color: G.light, fontWeight: 700 }}>⌚ From {SLEEP_SOURCE_NAMES[night.source] || night.source}</div>
      </button>
      {open && <SleepSheet userId={userId} night={night.night} onClose={() => setOpen(false)} />}
    </>
  );
}

function Tile({ v, l }: { v: string; l: string }) {
  return <div style={{ flex: 1, background: G.bg, borderRadius: 12, padding: "10px 6px", textAlign: "center" }}><b style={{ display: "block", fontSize: 16 }}>{v}</b><span style={{ fontSize: 11, color: G.sub }}>{l}</span></div>;
}
const secS: React.CSSProperties = { background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 16, padding: "12px 13px", marginTop: 10 };
const secH: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: G.sub, letterSpacing: ".06em", textTransform: "uppercase", marginBottom: 8, display: "flex", alignItems: "center" };

function Timeline({ n }: { n: SleepNight }) {
  if (!n.stages?.length || !n.start_at || !n.end_at) return null;
  const a = +new Date(n.start_at), b = +new Date(n.end_at), span = Math.max(1, b - a);
  const ticks: number[] = [];
  const first = new Date(a); first.setMinutes(0, 0, 0); first.setHours(first.getHours() + 1);
  for (let t = +first; t < b; t += 2 * 3600000) ticks.push(t);
  return (
    <div>
      <div style={{ position: "relative", height: 88 }}>
        {STAGES.map((s, row) => (
          <div key={s} style={{ position: "absolute", left: 0, right: 0, top: row * 22, height: 18 }}>
            {n.stages!.filter(x => x.s === s).map((x, i) => {
              const l = ((+new Date(x.a) - a) / span) * 100, w = ((+new Date(x.b) - +new Date(x.a)) / span) * 100;
              return <div key={i} style={{ position: "absolute", left: `${l}%`, width: `${Math.max(0.6, w)}%`, top: 0, bottom: 0, background: STAGE_COLORS[s], borderRadius: 3 }} />;
            })}
          </div>
        ))}
      </div>
      <div style={{ position: "relative", height: 16, marginTop: 4, fontSize: 10.5, color: "#6B7280" }}>
        {ticks.map(t => <span key={t} style={{ position: "absolute", left: `${((t - a) / span) * 100}%`, transform: "translateX(-50%)", whiteSpace: "nowrap" }}>{new Date(t).toLocaleTimeString(undefined, { hour: "numeric" })}</span>)}
      </div>
    </div>
  );
}

function Bars({ nights, days, end }: { nights: Record<string, SleepNight>; days: number; end: string }) {
  const list = Array.from({ length: days }, (_, i) => addDays(end, i - days + 1));
  const max = Math.max(SLEEP_GOAL_MIN * 1.15, ...list.map(d => nights[d]?.total_min || 0));
  const H = 140;
  return (
    <div style={{ position: "relative", height: H + 18, display: "flex", alignItems: "flex-end", gap: days > 10 ? 2 : 8 }}>
      <div style={{ position: "absolute", left: 0, right: 0, bottom: 18 + (SLEEP_GOAL_MIN / max) * H, borderTop: `1.5px dashed ${G.accent}`, opacity: 0.6 }} />
      {list.map(d => {
        const n = nights[d]; const h = n ? (n.total_min / max) * H : 0;
        return (
          <div key={d} style={{ flex: 1, textAlign: "center", minWidth: 0 }}>
            <div title={n ? fmtDur(n.total_min) : "No data"} style={{ height: Math.max(n ? 3 : 2, h), background: n ? (n.total_min >= SLEEP_GOAL_MIN ? G.accent : G.dim) : G.line, borderRadius: "5px 5px 2px 2px", outline: d === end ? `1.5px solid ${G.light}` : "none" }} />
            <div style={{ fontSize: 10, color: d === end ? G.text : G.sub, marginTop: 4, height: 14, overflow: "hidden" }}>
              {days <= 7 ? new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "narrow" }) : (new Date(d + "T12:00:00").getDate() % 5 === 1 ? new Date(d + "T12:00:00").getDate() : "")}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Summary({ nights, days, end }: { nights: Record<string, SleepNight>; days: number; end: string }) {
  const list = Array.from({ length: days }, (_, i) => nights[addDays(end, i - days + 1)]).filter(Boolean) as SleepNight[];
  if (!list.length) return <div style={{ ...secS, color: G.sub, fontSize: 13, textAlign: "center" }}>No sleep data for these nights.</div>;
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const beds = list.filter(n => n.start_at).map(n => bedMinutes(n.start_at!));
  const wakes = list.filter(n => n.end_at).map(n => { const d = new Date(n.end_at!); return d.getHours() * 60 + d.getMinutes(); });
  const avgBed = beds.length ? avg(beds) : null;
  const spread = beds.length > 1 && avgBed != null ? Math.round(avg(beds.map(b => Math.abs(b - avgBed))) * 2) : null;
  return (
    <>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 10 }}>
        <Tile v={fmtDur(avg(list.map(n => n.total_min)))} l="Avg sleep" />
        <Tile v={String(Math.round(avg(list.map(sleepScore))))} l="Avg score" />
        {avgBed != null && <Tile v={fmtClock(avgBed)} l="Avg bedtime" />}
        {wakes.length > 0 && <Tile v={fmtClock(avg(wakes))} l="Avg wake up" />}
      </div>
      {spread != null && (
        <div style={secS}>
          <div style={secH}>Consistency</div>
          <div style={{ fontSize: 13.5 }}>Your bedtime varied by <b style={{ color: spread > 30 ? G.gold : G.light }}>{spread} min</b>{days <= 7 ? " this week" : " this month"}.</div>
          <div style={{ fontSize: 12, color: G.sub, marginTop: 3 }}>Going to bed within 30 min of the same time helps your score.</div>
        </div>
      )}
    </>
  );
}

/** Full Sleep screen: Last night / Week / Month. */
export function SleepSheet({ userId, night, onClose }: { userId: string; night: string; onClose: () => void }) {
  const [rows, setRows] = useState<SleepNight[] | null>(null);
  const [tab, setTab] = useState<"night" | "week" | "month">("night");
  const [sel, setSel] = useState(night);
  const [ok, setOk] = useState(false);
  useEffect(() => { setOk(true); const o = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = o; }; }, []);
  useEffect(() => {
    (supabase as any).from("sleep_logs").select("*").eq("user_id", userId).gte("night", addDays(night, -40)).lte("night", addDays(night, 40))
      .order("night", { ascending: false }).then(({ data }: any) => setRows(data || []));
  }, [userId, night]);
  const nights = useMemo(() => bestPerNight(rows || []), [rows]);
  const n = nights[sel];
  const dates = Object.keys(nights).sort();
  const idx = dates.indexOf(sel);
  const others = Object.values(nights).filter(x => x.night !== sel && x.night >= addDays(sel, -30) && x.night < sel);
  const avgOther = others.length ? others.reduce((a, b) => a + b.total_min, 0) / others.length : null;
  const chip = (on: boolean): React.CSSProperties => ({ fontSize: 13, padding: "6px 14px", borderRadius: 99, border: `1.5px solid ${on ? G.accent : G.border}`, background: on ? G.green : "transparent", color: on ? "#fff" : "#C9D3CD", cursor: "pointer" });
  if (!ok) return null;
  return createPortal(
    <div style={{ position: "fixed", inset: 0, zIndex: 9500, background: "rgba(0,0,0,.6)", display: "flex", justifyContent: "center" }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 560, height: "100%", background: G.bg, color: G.text, display: "flex", flexDirection: "column" }}>
        <div style={{ display: "flex", alignItems: "center", padding: "calc(env(safe-area-inset-top, 0px) + 12px) 16px 10px", borderBottom: `1px solid ${G.line}` }}>
          <button onClick={onClose} style={{ background: "none", border: "none", color: G.light, fontWeight: 800, fontSize: 15, cursor: "pointer", padding: 0 }}>‹ Back</button>
          <b style={{ margin: "0 auto", fontSize: 16, paddingRight: 44 }}>Sleep</b>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px calc(env(safe-area-inset-bottom, 0px) + 24px)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={chip(tab === "night")} onClick={() => setTab("night")}>Last night</span>
            <span style={chip(tab === "week")} onClick={() => setTab("week")}>Week</span>
            <span style={chip(tab === "month")} onClick={() => setTab("month")}>Month</span>
            {n && <span style={{ marginLeft: "auto", fontSize: 11, color: G.light, background: "#1A2A22", padding: "4px 10px", borderRadius: 99, whiteSpace: "nowrap" }}>⌚ {SLEEP_SOURCE_NAMES[n.source] || n.source}</span>}
          </div>
          {rows === null ? <div style={{ color: G.sub, textAlign: "center", padding: 40 }}>Loading…</div>
            : tab === "night" ? (
              <>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12, fontSize: 13, color: G.sub }}>
                  <button disabled={idx <= 0} onClick={() => idx > 0 && setSel(dates[idx - 1])} style={{ background: "none", border: "none", color: idx > 0 ? G.light : "#3A4A40", fontSize: 20, cursor: idx > 0 ? "pointer" : "default" }}>‹</button>
                  <span>Night ending {fmtNight(sel)}</span>
                  <button disabled={idx < 0 || idx >= dates.length - 1} onClick={() => idx < dates.length - 1 && setSel(dates[idx + 1])} style={{ background: "none", border: "none", color: idx >= 0 && idx < dates.length - 1 ? G.light : "#3A4A40", fontSize: 20, cursor: "pointer" }}>›</button>
                </div>
                {!n ? <div style={{ ...secS, color: G.sub, textAlign: "center" }}>No sleep data for this night.</div> : <>
                  <div style={{ ...secS, display: "flex", alignItems: "center", gap: 14 }}>
                    <Ring score={sleepScore(n)} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 26, fontWeight: 800 }}>{fmtDur(n.total_min)}</div>
                      {n.start_at && n.end_at && <div style={{ fontSize: 12.5, color: G.sub }}>{fmtTime(n.start_at)} to {fmtTime(n.end_at)}</div>}
                      {avgOther != null && Math.abs(n.total_min - avgOther) >= 5 && (
                        <div style={{ fontSize: 12.5, color: n.total_min >= avgOther ? G.light : G.gold, marginTop: 4 }}>
                          {n.total_min >= avgOther ? "↗" : "↘"} {fmtDur(Math.abs(n.total_min - avgOther))} {n.total_min >= avgOther ? "more" : "less"} than your average</div>
                      )}
                    </div>
                  </div>
                  {(n.deep_min != null || n.rem_min != null || n.stages?.length) && (
                    <div style={secS}>
                      <div style={secH}>Sleep stages</div>
                      {n.stages?.length ? <Timeline n={n} /> : <StageBar n={n} height={14} />}
                      <div style={{ marginTop: 8 }}>
                        {STAGES.map(s => {
                          const v = (n as any)[`${s}_min`] as number | null;
                          if (v == null) return null;
                          const tot = STAGES.reduce((a, x) => a + ((n as any)[`${x}_min`] || 0), 0) || 1;
                          return (
                            <div key={s} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", borderBottom: `1px solid ${G.line}`, fontSize: 13.5 }}>
                              <span style={{ width: 11, height: 11, borderRadius: 3, background: STAGE_COLORS[s] }} />{STAGE_LABELS[s]}
                              <span style={{ marginLeft: "auto", color: G.sub }}>{fmtDur(v)} · {Math.round((v / tot) * 100)}%</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {(n.resting_hr != null || n.hrv != null || n.awakenings != null) && (
                    <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
                      {n.resting_hr != null && <Tile v={String(Math.round(n.resting_hr))} l="Resting HR" />}
                      {n.hrv != null && <Tile v={`${Math.round(n.hrv)} ms`} l="HRV" />}
                      {n.awakenings != null && <Tile v={String(n.awakenings)} l="Times awake" />}
                    </div>
                  )}
                </>}
              </>
            ) : (
              <>
                <div style={secS}>
                  <div style={secH}>{tab === "week" ? "This week" : "Last 30 nights"}<span style={{ marginLeft: "auto", textTransform: "none", letterSpacing: 0, color: G.light, fontWeight: 700 }}>Goal {SLEEP_GOAL_MIN / 60}h</span></div>
                  <Bars nights={nights} days={tab === "week" ? 7 : 30} end={sel} />
                </div>
                <Summary nights={nights} days={tab === "week" ? 7 : 30} end={sel} />
              </>
            )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
