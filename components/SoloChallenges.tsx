"use client";
// ─── Solo Challenges (Goals tab) ────────────────────────────────────────────
// 75 Hard, 75 Medium/Soft, streaks, rep ramps… done on your own (no group).
// Each day is a checklist. Tasks tick themselves from what you log (workouts,
// outdoor workouts, water, steps, photos…); the rest you tap to check off.

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "@/lib/supabase";
import { SOLO_PRESETS, type SoloPreset } from "@/lib/groupChallenges";

const C = {
  green: "#1F5F3F", accent: "#4A9D6E", light: "#7FBF98", gold: "#F5A623",
  text: "#F0F0F0", sub: "#9CA3AF", card: "#161D19", bg: "#0E1311", border: "#1E3D34",
};
const GRAD = "linear-gradient(135deg,#1F5F3F,#4A9D6E)";

async function api(action: string, payload: any = {}): Promise<any> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  } catch {}
  try {
    const res = await fetch("/api/db", { method: "POST", headers, body: JSON.stringify({ action, payload: { ...payload, tz: new Date().getTimezoneOffset() } }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && !json.error) json.error = "Something went wrong — try again.";
    return json;
  } catch {
    return { error: "Couldn't reach the server — try again." };
  }
}

type Task = {
  id: string; label: string; emoji: string; metric?: string; manual?: boolean;
  done: boolean; auto: boolean; value: number; target: number; ramp?: any;
};
type Challenge = {
  id: string; preset: string; name: string; emoji: string; days: number; strict: boolean;
  start_date: string; endDate: string; status: "upcoming" | "live" | "ended"; dayNum: number;
  completedDays: number; streak: number; restarts: number; restarted: boolean; finished: boolean;
  tasks: Task[];
};

const fmt = (day: string) => new Date(day + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });

// Progress text for auto-tracked tasks ("1 / 2", "64 / 128 oz", "6,200 / 10,000")
function progressText(t: Task): string | null {
  if (!t.metric) return null;
  const v = Math.round((t.value || 0) * 10) / 10;
  const n = (x: number) => x.toLocaleString();
  if (t.metric === "water_oz") return `${n(v)} / ${n(t.target)} oz`;
  if (t.metric === "run_mi") return `${n(v)} / ${n(t.target)} mi`;
  if (t.target <= 1) return null;
  return `${n(v)} / ${n(t.target)}`;
}

// What the picker says about each task: does it tick itself?
function howItChecks(t: any): string {
  const autoWhat: Record<string, string> = {
    workout: "when you log a workout",
    workout_45: "when you log a workout of 45+ min",
    outdoor_workout: "when you log an outdoor run, walk, hike or ride — or switch on “Outdoors”",
    water_oz: "when you log water",
    progress_photo: "when you add a photo to a workout",
    steps: "from your logged / synced steps",
    run_mi: "when you log a run",
    meal: "when you log meals",
    meditation: "when you log meditation or breathwork",
    cold_plunge: "when you log a cold plunge",
    pushups: "from push-up reps you log",
    squats: "from bodyweight squat reps you log",
  };
  if (t.metric && autoWhat[t.metric]) return `Auto ✓ ${autoWhat[t.metric]}${t.manual ? " (or tap)" : ""}`;
  return "Tap to check off";
}

export default function SoloChallenges() {
  const [list, setList] = useState<Challenge[] | null>(null);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await api("solo_list");
    if (r.setup_needed) { setSetupNeeded(true); setList([]); return; }
    setList(r.challenges || []);
  }, []);

  useEffect(() => { load(); }, [load]);
  // Re-check when you come back to the app/tab (e.g. after logging a workout)
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [load]);

  async function toggle(c: Challenge, t: Task) {
    if (!t.manual || t.auto) return;
    const key = c.id + t.id;
    setBusy(key);
    // optimistic
    setList(l => (l || []).map(x => x.id !== c.id ? x : { ...x, tasks: x.tasks.map(y => y.id === t.id ? { ...y, done: !y.done } : y) }));
    const r = await api("solo_checkin", { challengeId: c.id, task: t.id });
    if (r.error) alert(r.error);
    await load();
    setBusy(null);
  }

  async function quit(c: Challenge) {
    const msg = c.status === "ended" ? `Remove ${c.name} from your list?` : `Quit ${c.name}? Your progress will be lost.`;
    if (!confirm(msg)) return;
    await api("solo_quit", { challengeId: c.id });
    load();
  }

  const active = (list || []).filter(c => c.status !== "ended");
  const ended = (list || []).filter(c => c.status === "ended");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 6 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ fontWeight: 900, fontSize: 18, color: C.text }}>🏆 Challenges</div>
        <button onClick={() => setShowPicker(true)} style={{ padding: "8px 14px", borderRadius: 12, border: "none", background: GRAD, color: "#fff", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>+ Start a Challenge</button>
      </div>

      {list === null ? (
        <div style={{ padding: "20px 0", textAlign: "center", color: C.sub, fontSize: 13 }}>Loading…</div>
      ) : setupNeeded ? (
        <div style={{ padding: "20px 16px", textAlign: "center", color: C.sub, fontSize: 13, background: C.card, borderRadius: 14, border: `1px dashed ${C.border}` }}>Challenges are almost ready — check back soon.</div>
      ) : active.length === 0 && ended.length === 0 ? (
        <button onClick={() => setShowPicker(true)} style={{ padding: "22px 16px", textAlign: "center", color: C.sub, fontSize: 13, background: C.card, borderRadius: 14, border: `1px dashed ${C.border}`, cursor: "pointer" }}>
          Try 75 Hard, a 30-day streak, 10K steps a day and more. <span style={{ color: C.light, fontWeight: 800 }}>Your logs check them off automatically.</span>
        </button>
      ) : null}

      {active.map(c => <ChallengeCard key={c.id} c={c} busy={busy} onToggle={toggle} onQuit={quit} />)}
      {ended.map(c => <ChallengeCard key={c.id} c={c} busy={busy} onToggle={toggle} onQuit={quit} />)}

      {/* Portal: the profile page sits inside a sliding (transformed) container,
          which would trap a position:fixed modal off-screen. */}
      {showPicker && typeof document !== "undefined" && createPortal(
        <Picker
          activePresets={new Set(active.map(c => c.preset))}
          onClose={() => setShowPicker(false)}
          onStarted={() => { setShowPicker(false); load(); }}
        />,
        document.body,
      )}
    </div>
  );
}

function ChallengeCard({ c, busy, onToggle, onQuit }: { c: Challenge; busy: string | null; onToggle: (c: Challenge, t: Task) => void; onQuit: (c: Challenge) => void }) {
  const doneCount = c.tasks.filter(t => t.done).length;
  const allDone = doneCount === c.tasks.length && c.tasks.length > 0;
  const pct = Math.min(100, Math.round((c.completedDays / c.days) * 100));
  return (
    <div style={{ background: C.card, border: `1.5px solid ${allDone && c.status === "live" ? C.accent : C.border}`, borderRadius: 16, padding: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ width: 42, height: 42, borderRadius: 12, background: "rgba(74,157,110,.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>{c.emoji}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 900, fontSize: 16, color: C.text }}>{c.name}</div>
          <div style={{ fontSize: 12, color: C.sub, fontWeight: 600 }}>
            {c.status === "upcoming" ? `Starts ${fmt(c.start_date)}`
              : c.status === "ended" ? (c.finished ? "Completed 🎉" : `Ended · ${c.completedDays}/${c.days} days`)
              : `Day ${Math.max(1, c.dayNum)} of ${c.days}${c.strict ? "" : ` · ${c.completedDays} done`}`}
          </div>
        </div>
        <button onClick={() => onQuit(c)} title={c.status === "ended" ? "Remove" : "Quit"} style={{ background: "transparent", border: "none", color: C.sub, fontSize: 12, fontWeight: 700, cursor: "pointer", padding: 6 }}>{c.status === "ended" ? "Remove" : "Quit"}</button>
      </div>

      <div style={{ height: 6, background: "#0E1311", borderRadius: 99, marginTop: 12, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: GRAD, borderRadius: 99, transition: "width .3s" }} />
      </div>

      {c.restarted && (
        <div style={{ marginTop: 10, padding: "8px 12px", borderRadius: 10, background: "rgba(245,166,35,.12)", color: C.gold, fontSize: 12, fontWeight: 700 }}>
          You missed a day, so {c.name} restarted at day 1. You've got this. 💪
        </div>
      )}

      {c.status === "live" && (
        <>
          <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".08em", textTransform: "uppercase", color: C.sub, margin: "14px 0 6px", display: "flex", justifyContent: "space-between" }}>
            <span>Today</span><span style={{ color: allDone ? C.light : C.sub }}>{allDone ? "All done ✓" : `${doneCount}/${c.tasks.length}`}</span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {c.tasks.map(t => {
              const tappable = !!t.manual && !t.auto;
              const prog = progressText(t);
              return (
                <button key={t.id} onClick={() => onToggle(c, t)} disabled={!tappable || busy === c.id + t.id}
                  style={{
                    display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left",
                    padding: "10px 12px", borderRadius: 12, cursor: tappable ? "pointer" : "default",
                    background: t.done ? "rgba(74,157,110,.12)" : C.bg, border: `1.5px solid ${t.done ? "rgba(74,157,110,.45)" : C.border}`,
                    color: C.text, opacity: busy === c.id + t.id ? 0.6 : 1,
                  }}>
                  <span style={{
                    width: 22, height: 22, borderRadius: "50%", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                    background: t.done ? C.accent : "transparent", border: `2px solid ${t.done ? C.accent : "#3A4A40"}`, color: "#fff", fontSize: 13, fontWeight: 900,
                  }}>{t.done ? "✓" : ""}</span>
                  <span style={{ fontSize: 16 }}>{t.emoji}</span>
                  <span style={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 700, textDecoration: t.done ? "none" : "none" }}>
                    {t.ramp ? `${t.target} ${t.label.toLowerCase()}` : t.label}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 800, whiteSpace: "nowrap", color: t.auto ? C.light : t.done ? C.light : t.metric ? C.sub : C.gold }}>
                    {t.auto ? "Auto ✓" : t.done ? "Done" : prog ? prog : t.manual ? "Tap" : "Log it"}
                  </span>
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function Picker({ activePresets, onClose, onStarted }: { activePresets: Set<string>; onClose: () => void; onStarted: () => void }) {
  const [sel, setSel] = useState<SoloPreset | null>(null);
  const [saving, setSaving] = useState(false);

  async function start(when: "today" | "tomorrow") {
    if (!sel) return;
    setSaving(true);
    const r = await api("solo_start", { preset: sel.id, startDate: when });
    setSaving(false);
    if (r.error) { alert(r.setup_needed ? "Challenges aren't set up yet — check back soon." : r.error); return; }
    onStarted();
  }

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 9999, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: C.bg, borderRadius: 22, padding: 20, width: "100%", maxWidth: 520, maxHeight: "88vh", overflowY: "auto", border: `1px solid ${C.border}` }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {sel && <button onClick={() => setSel(null)} style={{ background: "transparent", border: "none", color: C.sub, fontSize: 20, cursor: "pointer", padding: 2 }}>‹</button>}
            <div style={{ fontWeight: 900, fontSize: 18, color: C.text }}>{sel ? `${sel.emoji} ${sel.name}` : "Pick a challenge"}</div>
          </div>
          <button onClick={onClose} style={{ background: "transparent", border: "none", color: C.sub, fontSize: 22, cursor: "pointer", lineHeight: 1, padding: 4 }}>×</button>
        </div>

        {!sel ? (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
            {SOLO_PRESETS.map(p => {
              const on = activePresets.has(p.id);
              return (
                <button key={p.id} onClick={() => setSel(p)} style={{
                  position: "relative", aspectRatio: "4 / 3", width: "100%", padding: 0, borderRadius: 16, overflow: "hidden",
                  cursor: "pointer", textAlign: "left", border: `2px solid ${on ? C.accent : C.border}`, background: C.card, color: C.text,
                }}>
                  {p.photo ? (
                    <img src={p.photo} alt="" loading="lazy" decoding="async" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" }} />
                  ) : (
                    <div style={{ position: "absolute", inset: 0, background: "radial-gradient(circle at 70% 25%, #2E6B4C 0%, #161D19 70%)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 40, paddingBottom: 26 }}>{p.emoji}</div>
                  )}
                  <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to top, rgba(0,0,0,0.88) 0%, rgba(0,0,0,0.35) 50%, rgba(0,0,0,0) 75%)" }} />
                  <div style={{ position: "absolute", top: 8, right: 8, fontSize: 10, fontWeight: 900, padding: "3px 8px", borderRadius: 99, background: "rgba(0,0,0,.55)", color: "#fff" }}>{on ? "IN PROGRESS" : `${p.days} DAYS`}</div>
                  <div style={{ position: "absolute", left: 12, right: 10, bottom: 10, fontWeight: 900, fontSize: 15, color: "#fff", textShadow: "0 1px 6px rgba(0,0,0,0.6)" }}>{p.name}</div>
                </button>
              );
            })}
          </div>
        ) : (
          <div>
            {sel.photo && <img src={sel.photo} alt="" style={{ width: "100%", aspectRatio: "16 / 9", objectFit: "cover", borderRadius: 14, display: "block", marginBottom: 12 }} />}
            <div style={{ fontSize: 14, color: C.text, lineHeight: 1.45, marginBottom: 6 }}>{sel.blurb}</div>
            <div style={{ fontSize: 12, color: C.sub, marginBottom: 12 }}>
              {sel.days} days{sel.strict ? " · Miss a day and you restart at day 1" : " · Every completed day counts"}
            </div>
            <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: ".08em", textTransform: "uppercase", color: C.sub, marginBottom: 6 }}>Every day</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 16 }}>
              {sel.tasks.map((t: any) => (
                <div key={t.id} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "10px 12px", borderRadius: 12, background: C.card, border: `1px solid ${C.border}` }}>
                  <span style={{ fontSize: 18 }}>{t.emoji}</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 800, color: C.text }}>{t.ramp ? `${t.label}: ${t.ramp.start} on day 1, +${t.ramp.step} a day` : t.label}</div>
                    <div style={{ fontSize: 12, color: t.metric ? C.light : C.gold, fontWeight: 600, marginTop: 2 }}>{howItChecks(t)}</div>
                  </div>
                </div>
              ))}
            </div>
            {activePresets.has(sel.id) ? (
              <div style={{ textAlign: "center", color: C.light, fontWeight: 800, fontSize: 14, padding: 10 }}>You're already doing this one 💪</div>
            ) : (
              <div style={{ display: "flex", gap: 8 }}>
                <button disabled={saving} onClick={() => start("today")} style={{ flex: 1, padding: "13px 0", borderRadius: 14, border: "none", background: GRAD, color: "#fff", fontWeight: 900, fontSize: 15, cursor: "pointer", opacity: saving ? 0.6 : 1 }}>Start today</button>
                <button disabled={saving} onClick={() => start("tomorrow")} style={{ flex: 1, padding: "13px 0", borderRadius: 14, border: `1.5px solid ${C.accent}`, background: "transparent", color: C.light, fontWeight: 900, fontSize: 15, cursor: "pointer", opacity: saving ? 0.6 : 1 }}>Start tomorrow</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
