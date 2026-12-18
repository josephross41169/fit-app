"use client";
// AI Coach on the Post page (FIT-88).
//   <AiWorkoutToday>  today's planned workout with "Start this workout" and an
//                     "Ask your coach" chat that can skip / swap / add
//                     exercises before or during the session.
//   <AiMealsToday>    today's planned meals: recipe, add a photo, log it.

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { compressImage } from "@/lib/compressImage";
import { coachApi, MealCard } from "@/components/AiCoachShared";
import { localDate, type PlanDay, type PlanExercise } from "@/lib/aiCoach";

const C = {
  card: "#141B17", card2: "#18211C", line: "#243329", line2: "#2E3D33", text: "#EEF3F0", sub: "#9DB0A6", faint: "#6C7F72",
  mint: "#4A9D6E", soft: "#7FBF98", green: "#1F5F3F", ghost: "rgba(74,157,110,0.16)",
};

// One shared fetch of the active plan per page view.
let planCache: { at: number; plan: any } | null = null;
async function getPlan(force = false) {
  if (!force && planCache && Date.now() - planCache.at < 60000) return planCache.plan;
  const today = localDate();
  const r = await coachApi("get", { today });
  let plan = r?.plan || null;
  // New week → run the weekly check-in first so today's workout is current.
  if (plan && r.complete) plan = null;
  else if (plan && r.due) { const a = await coachApi("assess", { today }); plan = a?.plan || plan; }
  planCache = { at: Date.now(), plan };
  return planCache.plan;
}
function todayOf(plan: any): PlanDay | null {
  const t = localDate();
  return (plan?.days || []).find((d: PlanDay) => d.date === t) || null;
}

const tag = (t: string) => (
  <span style={{ fontSize: 10.5, padding: "2px 8px", borderRadius: 99, background: C.ghost, color: C.soft, fontWeight: 800, marginLeft: 6, whiteSpace: "nowrap" }}>{t}</span>
);

export function AiWorkoutToday({ onStart, onApply, during }: {
  /** Load these exercises into the workout form. */
  onStart: (day: { label: string; focus?: string; exercises: PlanExercise[] }) => void;
  /** During a session: apply the coach's changes to the form. */
  onApply?: (exercises: PlanExercise[]) => void;
  /** Shown inside the lifting screen (compact header, chat open). */
  during?: boolean;
}) {
  const [plan, setPlan] = useState<any>(null);
  const [day, setDay] = useState<PlanDay | null>(null);
  const [list, setList] = useState<PlanExercise[]>([]);
  const [msgs, setMsgs] = useState<{ role: "user" | "coach"; text: string }[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [chatOpen, setChatOpen] = useState(!!during);
  const [collapsed, setCollapsed] = useState(!!during);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getPlan().then((p) => {
      setPlan(p);
      const d = todayOf(p);
      setDay(d);
      setList(d?.exercises || []);
    });
  }, []);
  useEffect(() => { const b = boxRef.current; if (b) b.scrollTop = b.scrollHeight; }, [msgs.length]);

  const send = useCallback(async (message: string) => {
    const m = message.trim();
    if (!m || sending || !day) return;
    setSending(true); setText("");
    const history = msgs;
    setMsgs((x) => [...x, { role: "user", text: m }]);
    const r = await coachApi("chat", { message: m, exercises: list, history, title: day.title });
    setSending(false);
    if (r.error) { setMsgs((x) => [...x, { role: "coach", text: r.error }]); return; }
    setMsgs((x) => [...x, { role: "coach", text: r.reply }]);
    if (Array.isArray(r.exercises)) {
      const changed = JSON.stringify(r.exercises) !== JSON.stringify(list);
      setList(r.exercises);
      if (changed) {
        if (plan?.id) coachApi("update_day", { planId: plan.id, date: day.date, exercises: r.exercises }).then(() => { planCache = null; });
        if (during && onApply) onApply(r.exercises);
      }
    }
  }, [sending, day, msgs, list, plan, during, onApply]);

  if (!day || (day.type === "rest" && !list.length)) {
    if (during || !day) return null;
    return (
      <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 16, padding: "12px 14px", color: C.text }}>
        <div style={{ fontSize: 12, color: C.soft, fontWeight: 800 }}>✨ From your AI plan</div>
        <div style={{ fontSize: 15, fontWeight: 800, marginTop: 4 }}>Rest day 🌙</div>
        <div style={{ fontSize: 13, color: C.sub, marginTop: 2 }}>{day.tip || "Recover today. An easy walk or stretching is a bonus."}</div>
      </div>
    );
  }

  return (
    <div className="funnel-wide" style={{ background: C.card, border: `1.5px solid ${C.mint}`, borderRadius: 18, padding: 14, color: C.text, textAlign: "left" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 12, color: C.soft, fontWeight: 800 }}>✨ {during ? "Your coach" : "From your AI plan · today"}</span>
        {during && <button type="button" onClick={() => setCollapsed((c) => !c)} style={{ background: "none", border: "none", color: C.sub, fontSize: 12.5, fontWeight: 800, cursor: "pointer" }}>{collapsed ? "Show plan" : "Hide plan"}</button>}
      </div>
      <div style={{ fontSize: 17, fontWeight: 900, marginTop: 4 }}>{day.title}{day.focus ? <span style={{ fontSize: 13, color: C.sub, fontWeight: 600 }}> · {day.focus}</span> : null}</div>
      {!collapsed && (
        <div style={{ marginTop: 6 }}>
          {list.map((e, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13.5, padding: "7px 0", borderTop: i ? `1px solid #1C2621` : "none" }}>
              <span style={{ minWidth: 0 }}>{e.name}{e.status === "swapped" ? tag("swapped in") : e.status === "added" ? tag("added") : null}</span>
              <span style={{ color: C.sub, flexShrink: 0 }}>{e.sets} × {e.reps}{e.weight ? ` @ ${e.weight}` : ""}</span>
            </div>
          ))}
        </div>
      )}
      {!during && (
        <button type="button" onClick={() => onStart({ label: day.title, focus: day.focus, exercises: list })}
          style={{ marginTop: 10, width: "100%", padding: "13px 0", borderRadius: 12, border: "none", background: C.mint, color: "#0E1A13", fontWeight: 900, fontSize: 15, cursor: "pointer" }}>
          Start this workout
        </button>
      )}

      {!chatOpen ? (
        <button type="button" onClick={() => setChatOpen(true)} style={{ marginTop: 8, width: "100%", padding: "11px 0", borderRadius: 12, border: `1.5px solid ${C.line2}`, background: "transparent", color: C.text, fontWeight: 800, fontSize: 14, cursor: "pointer" }}>
          💬 Ask your coach about this workout
        </button>
      ) : (
        <div style={{ marginTop: 10, background: "#0E1311", border: `1px solid ${C.line}`, borderRadius: 14, padding: 10 }}>
          <div ref={boxRef} style={{ maxHeight: 260, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
            {msgs.length === 0 && <div style={{ fontSize: 12.5, color: C.faint, padding: "4px 2px" }}>Skip, swap or add exercises, tell it something hurts, or ask how to do a move. Changes update the workout{during ? " and your log" : ""}.</div>}
            {msgs.map((m, i) => (
              <div key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "flex-start", maxWidth: "88%", background: m.role === "user" ? C.green : C.card2, borderRadius: 12, padding: "8px 11px", fontSize: 13.5, lineHeight: 1.45, whiteSpace: "pre-wrap" }}>{m.text}</div>
            ))}
            {sending && <div style={{ alignSelf: "flex-start", fontSize: 12.5, color: C.sub, padding: "4px 2px" }}>Coach is thinking…</div>}
          </div>
          {msgs.length === 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
              {[during ? "I also did 3 sets of dips" : "Swap the first exercise", "Something hurts", "I only have 30 minutes"].map((q) => (
                <button key={q} type="button" onClick={() => send(q)} style={{ border: `1px solid ${C.line2}`, background: C.card2, color: C.soft, borderRadius: 99, padding: "5px 10px", fontSize: 12, cursor: "pointer" }}>{q}</button>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
            <input value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} placeholder="Ask your coach"
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); send(text); } }}
              style={{ flex: 1, minWidth: 0, background: C.card, border: `1px solid ${C.line}`, borderRadius: 18, padding: "9px 13px", color: C.text, fontSize: 16, outline: "none", fontFamily: "inherit" }} />
            <button type="button" onClick={() => send(text)} disabled={sending || !text.trim()} aria-label="Send"
              style={{ width: 40, height: 40, borderRadius: "50%", border: "none", background: text.trim() ? C.mint : C.line, color: "#0E1A13", cursor: "pointer", flexShrink: 0 }}>➤</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AiMealsToday({ userId, onSnap }: { userId: string; onSnap: () => void }) {
  const [day, setDay] = useState<PlanDay | null>(null);
  const [logged, setLogged] = useState<Set<string>>(new Set());
  const [photos, setPhotos] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState("");

  const loadLogged = useCallback(async () => {
    const t = new Date();
    const start = new Date(t.getFullYear(), t.getMonth(), t.getDate()).toISOString();
    const { data } = await supabase.from("activity_logs").select("notes").eq("user_id", userId).eq("log_type", "nutrition").gte("logged_at", start);
    setLogged(new Set((data || []).map((r: any) => String(r.notes || "")).filter((n) => n.startsWith("AI plan: ")).map((n) => n.slice(9))));
  }, [userId]);
  useEffect(() => { getPlan().then((p) => setDay(todayOf(p))); loadLogged(); }, [loadLogged]);

  const pick = (i: number) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = "";
    if (!f) return;
    const r = new FileReader();
    r.onload = () => setPhotos((p) => ({ ...p, [i]: String(r.result) }));
    r.readAsDataURL(f);
  };

  const log = async (i: number) => {
    const m = day?.meals[i];
    if (!m) return;
    setBusy(i); setErr("");
    let photo_url: string | null = null;
    try {
      if (photos[i]) photo_url = await uploadPhoto(await compressImage(photos[i]), "activity", `${userId}/meal-${Date.now()}.jpg`);
    } catch {}
    const slot = /breakfast/i.test(m.slot) ? "Breakfast" : /lunch/i.test(m.slot) ? "Lunch" : /dinner/i.test(m.slot) ? "Dinner" : "Snack";
    const { error } = await supabase.from("activity_logs").insert({
      user_id: userId, is_public: true, logged_at: new Date().toISOString(), log_type: "nutrition", meal_type: slot,
      food_items: [{ name: m.name, qty: "1", calories: String(m.kcal), protein: String(m.protein), carbs: String(m.carbs), fat: String(m.fat) }],
      calories_total: m.kcal, protein_g: m.protein, carbs_g: m.carbs, fat_g: m.fat,
      notes: `AI plan: ${m.name}`, photo_url,
    } as any);
    setBusy(null);
    if (error) { setErr("Couldn't log that meal. Try again."); return; }
    setLogged((s) => new Set(s).add(m.name));
  };

  if (!day || !day.meals?.length) return null;
  const done = day.meals.filter((m) => logged.has(m.name));
  const kcal = done.reduce((s, m) => s + m.kcal, 0);
  const goal = day.meals.reduce((s, m) => s + m.kcal, 0);
  return (
    <div style={{ color: C.text }}>
      <button type="button" onClick={onSnap} style={{ width: "100%", padding: "14px 0", borderRadius: 14, border: `1.5px dashed ${C.mint}`, background: "transparent", color: C.soft, fontWeight: 900, fontSize: 15, cursor: "pointer" }}>
        📸 Snap a photo of your meal
      </button>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 16 }}>
        <span style={{ fontSize: 12, fontWeight: 900, letterSpacing: 1, textTransform: "uppercase", color: C.soft }}>✨ Today&apos;s meals from your plan</span>
        <span style={{ fontSize: 12.5, color: C.sub }}>{kcal.toLocaleString()} / {goal.toLocaleString()} kcal</span>
      </div>
      <div style={{ height: 6, borderRadius: 6, background: C.line, overflow: "hidden", marginTop: 8 }}><div style={{ height: "100%", width: `${goal ? Math.min(100, Math.round((kcal / goal) * 100)) : 0}%`, background: C.mint }} /></div>
      {err && <div role="alert" style={{ color: "#FCA5A5", fontSize: 13, marginTop: 8 }}>{err}</div>}
      {day.meals.map((m, i) => {
        const isDone = logged.has(m.name);
        return (
          <MealCard key={i} m={m} right={
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {!isDone && (
                <label title="Add a photo" style={{ width: 44, height: 44, borderRadius: 10, overflow: "hidden", border: photos[i] ? "none" : `1.5px dashed ${C.line2}`, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", color: C.soft, fontSize: 18 }}>
                  {photos[i] ? <img src={photos[i]} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : "📷"}
                  <input type="file" accept="image/*" style={{ display: "none" }} onChange={pick(i)} />
                </label>
              )}
              {isDone
                ? <span style={{ fontSize: 11.5, padding: "4px 10px", borderRadius: 99, background: C.ghost, color: C.soft, fontWeight: 800 }}>✓ Logged</span>
                : <button type="button" onClick={() => log(i)} disabled={busy !== null} style={{ border: "none", background: C.mint, color: "#0E1A13", borderRadius: 10, padding: "9px 12px", fontWeight: 900, fontSize: 13, cursor: "pointer" }}>{busy === i ? "…" : "Log it"}</button>}
            </div>
          } />
        );
      })}
    </div>
  );
}
