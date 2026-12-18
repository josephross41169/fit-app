"use client";
// AI Coach (FIT-88). Three steps:
//   1. Intake — goals, body, schedule, access, injuries, foods they like,
//      how they eat, nutrient focus, plus free text and photos.
//   2. Confirm — the AI's summary of how it will coach them (no specific
//      workouts or meals yet): approach, what it won't program, foods,
//      daily macro + micro targets.
//   3. Plan — the week it built: each day's workout (sets, reps, weights)
//      and meals with recipes, plus a grocery list. Today's workout and
//      meals also show up on the Post page, ready to log.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { compressImage } from "@/lib/compressImage";
import { coachApi, MealCard } from "@/components/AiCoachShared";
import {
  GOALS, TRAINING_FOR, EXPERIENCE, ACCESS, INJURIES, CUISINES, PROTEINS, CARBS, DIETS, FOCUS_NUTRIENTS, COOKING, BUDGET, EATING_OUT,
  DOW, PLAN_LENGTHS, localDate, addDays, dowOf, groceryList, weeksUntil,
  type CoachIntake, type CoachSummary, type PlanDay, type PlanChange,
} from "@/lib/aiCoach";

const C = {
  bg: "#0E1311", card: "#141B17", card2: "#18211C", line: "#243329", line2: "#2E3D33",
  text: "#EEF3F0", sub: "#9DB0A6", faint: "#6C7F72", mint: "#4A9D6E", soft: "#7FBF98", green: "#1F5F3F",
  ghost: "rgba(74,157,110,0.16)", red: "#F3C2C2", redLine: "#7A3E3E", gold: "#F5A623",
};

const DEFAULT_INTAKE: CoachIntake = {
  goal: "", trainingFor: null, eventDate: null, planWeeks: 12, heightIn: null, weightLb: null, age: null, sex: "unspecified",
  experience: "intermediate", days: 4, minutes: 60, access: [], injuries: [], injuryNotes: "",
  cuisines: [], proteins: [], carbs: [], diet: "No restrictions", allergies: "", dislikes: "",
  mealsPerDay: 3, snacks: 1, cooking: "quick", budget: "mid", eatingOut: "sometimes", supplements: "",
  focusNutrients: [], notes: "", photos: [],
};
const PHOTO_KINDS = ["Physique goal", "My progress", "Food I love", "Want to make"];

// ── small UI pieces ──────────────────────────────────────────────────────────
function Sec({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ marginTop: 26 }}>
      <div style={{ fontSize: 12, fontWeight: 900, letterSpacing: 1, textTransform: "uppercase", color: C.soft }}>{title}</div>
      {hint && <div style={{ fontSize: 12.5, color: C.sub, marginTop: 3 }}>{hint}</div>}
      <div style={{ marginTop: 10 }}>{children}</div>
    </div>
  );
}
function Chip({ on, children, onClick, tone }: { on: boolean; children: React.ReactNode; onClick: () => void; tone?: "no" }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} style={{
      padding: "8px 13px", borderRadius: 99, cursor: "pointer", fontSize: 13.5, fontWeight: 700, fontFamily: "inherit",
      border: `1.5px solid ${on ? (tone === "no" ? C.redLine : C.mint) : C.line2}`,
      background: on ? (tone === "no" ? "rgba(220,80,80,.10)" : C.ghost) : C.card, color: on ? C.text : C.sub,
    }}>{children}</button>
  );
}
const chips: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 7 };
const field: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: C.card, border: `1.5px solid ${C.line2}`, borderRadius: 12, padding: "11px 12px", color: C.text, fontSize: 16, outline: "none", fontFamily: "inherit" };
const lbl: React.CSSProperties = { fontSize: 12, color: C.sub, fontWeight: 700, marginBottom: 5, display: "block" };
const btn = (primary = true): React.CSSProperties => ({
  width: "100%", padding: "15px 0", borderRadius: 14, border: primary ? "none" : `1.5px solid ${C.line2}`, cursor: "pointer",
  background: primary ? C.mint : "transparent", color: primary ? "#0E1A13" : C.text, fontWeight: 900, fontSize: 15, fontFamily: "inherit",
});
const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

// ── Step 1: intake ───────────────────────────────────────────────────────────
function Intake({ value, onChange, onSubmit, busy, err }: { value: CoachIntake; onChange: (v: CoachIntake) => void; onSubmit: () => void; busy: boolean; err: string }) {
  const { user } = useAuth();
  const v = value;
  const set = (patch: Partial<CoachIntake>) => onChange({ ...v, ...patch });
  const [ft, setFt] = useState(v.heightIn ? String(Math.floor(v.heightIn / 12)) : "");
  const [inch, setInch] = useState(v.heightIn ? String(Math.round(v.heightIn % 12)) : "");
  const [uploading, setUploading] = useState(false);
  const [kind, setKind] = useState(PHOTO_KINDS[0]);
  useEffect(() => { const h = (parseInt(ft) || 0) * 12 + (parseInt(inch) || 0); set({ heightIn: h > 0 ? h : null }); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [ft, inch]);

  const addPhotos = async (files: FileList | null) => {
    if (!files || !user) return;
    setUploading(true);
    const added: { url: string; kind: string }[] = [];
    for (const f of Array.from(files).slice(0, 6)) {
      try {
        const small = await compressImage(f, 1200, 0.8);
        const url = await uploadPhoto(small, "activity", `${user.id}/coach-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`);
        if (url) added.push({ url, kind });
      } catch {}
    }
    set({ photos: [...(v.photos || []), ...added].slice(0, 6) });
    setUploading(false);
  };

  return (
    <div>
      <Sec title="Main goal">
        <div style={chips}>{GOALS.map((g) => <Chip key={g.id} on={v.goal === g.id} onClick={() => set({ goal: g.id })}>{g.icon} {g.label}</Chip>)}</div>
      </Sec>
      <Sec title="Training for" hint="Optional. Adds event-specific work and a finish date.">
        <div style={chips}>{TRAINING_FOR.map((t) => <Chip key={t} on={v.trainingFor === t} onClick={() => set({ trainingFor: v.trainingFor === t ? null : t })}>{t}</Chip>)}</div>
        {v.trainingFor && v.trainingFor !== "Just getting fit" && (
          <div style={{ marginTop: 10, maxWidth: 240 }}>
            <label style={lbl}>Event date</label>
            <input type="date" value={v.eventDate || ""} onChange={(e) => set({ eventDate: e.target.value || null })} style={field} />
          </div>
        )}
      </Sec>

      <Sec title="Plan length" hint="Your plan stays the same week to week. Each week your coach checks what you logged and fine-tunes it.">
        <div style={chips}>
          {PLAN_LENGTHS.map((n) => <Chip key={n} on={v.planWeeks === n} onClick={() => set({ planWeeks: n })}>{n} weeks</Chip>)}
          {weeksUntil(v.eventDate) && <Chip on={v.planWeeks == null} onClick={() => set({ planWeeks: null })}>Until my event ({weeksUntil(v.eventDate)} weeks)</Chip>}
        </div>
      </Sec>

      <Sec title="About you">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 10 }}>
          <div><label style={lbl}>Height</label><div style={{ display: "flex", gap: 6 }}>
            <input inputMode="numeric" value={ft} onChange={(e) => setFt(e.target.value.replace(/\D/g, "").slice(0, 1))} placeholder="ft" style={field} />
            <input inputMode="numeric" value={inch} onChange={(e) => setInch(e.target.value.replace(/\D/g, "").slice(0, 2))} placeholder="in" style={field} />
          </div></div>
          <div><label style={lbl}>Weight (lb)</label><input inputMode="numeric" value={v.weightLb ?? ""} onChange={(e) => set({ weightLb: parseInt(e.target.value) || null })} placeholder="—" style={field} /></div>
          <div><label style={lbl}>Age</label><input inputMode="numeric" value={v.age ?? ""} onChange={(e) => set({ age: parseInt(e.target.value) || null })} placeholder="—" style={field} /></div>
        </div>
        <div style={{ ...chips, marginTop: 10 }}>
          {([["male", "Male"], ["female", "Female"], ["unspecified", "Prefer not to say"]] as const).map(([id, l]) => <Chip key={id} on={v.sex === id} onClick={() => set({ sex: id })}>{l}</Chip>)}
        </div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Experience</div>
        <div style={chips}>{EXPERIENCE.map((x) => <Chip key={x.id} on={v.experience === x.id} onClick={() => set({ experience: x.id })}>{x.label} · <span style={{ fontWeight: 500 }}>{x.sub}</span></Chip>)}</div>
      </Sec>

      <Sec title="Schedule">
        <div style={chips}>{[2, 3, 4, 5, 6].map((n) => <Chip key={n} on={v.days === n} onClick={() => set({ days: n })}>{n} days / week</Chip>)}</div>
        <div style={{ ...chips, marginTop: 8 }}>{[30, 45, 60, 75, 90].map((n) => <Chip key={n} on={v.minutes === n} onClick={() => set({ minutes: n })}>{n} min</Chip>)}</div>
      </Sec>

      <Sec title="What you have access to">
        <div style={chips}>{ACCESS.map((a) => <Chip key={a} on={v.access.includes(a)} onClick={() => set({ access: toggle(v.access, a) })}>{a}</Chip>)}</div>
      </Sec>

      <Sec title="Injuries and limitations" hint="Past or current. The coach will work around them.">
        <div style={chips}>{INJURIES.map((a) => <Chip key={a} on={v.injuries.includes(a)} onClick={() => set({ injuries: a === "None" ? (v.injuries.includes("None") ? [] : ["None"]) : toggle(v.injuries.filter((x) => x !== "None"), a) })}>{a}</Chip>)}</div>
        <textarea value={v.injuryNotes || ""} onChange={(e) => set({ injuryNotes: e.target.value.slice(0, 600) })} rows={2}
          placeholder="Details: what happened, what movements bother it, anything a doctor told you to avoid" style={{ ...field, marginTop: 10, resize: "vertical", fontSize: 15 }} />
      </Sec>

      <Sec title="Foods you like and want to eat">
        <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 8 }}>Cuisines</div>
        <div style={chips}>{CUISINES.map((a) => <Chip key={a} on={v.cuisines.includes(a)} onClick={() => set({ cuisines: toggle(v.cuisines, a) })}>{a}</Chip>)}</div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Proteins</div>
        <div style={chips}>{PROTEINS.map((a) => <Chip key={a} on={v.proteins.includes(a)} onClick={() => set({ proteins: toggle(v.proteins, a) })}>{a}</Chip>)}</div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Carbs and extras</div>
        <div style={chips}>{CARBS.map((a) => <Chip key={a} on={v.carbs.includes(a)} onClick={() => set({ carbs: toggle(v.carbs, a) })}>{a}</Chip>)}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 10, marginTop: 14 }}>
          <div><label style={lbl}>Allergies</label><input value={v.allergies || ""} onChange={(e) => set({ allergies: e.target.value.slice(0, 200) })} placeholder="Peanuts, shellfish…" style={field} /></div>
          <div><label style={lbl}>Foods you won&apos;t eat</label><input value={v.dislikes || ""} onChange={(e) => set({ dislikes: e.target.value.slice(0, 200) })} placeholder="Mushrooms, olives…" style={field} /></div>
        </div>
      </Sec>

      <Sec title="How you eat">
        <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 8 }}>Diet style</div>
        <div style={chips}>{DIETS.map((d) => <Chip key={d} on={v.diet === d} onClick={() => set({ diet: d })}>{d}</Chip>)}</div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Meals and snacks a day</div>
        <div style={chips}>
          {[2, 3, 4, 5].map((n) => <Chip key={n} on={v.mealsPerDay === n} onClick={() => set({ mealsPerDay: n })}>{n} meals</Chip>)}
          {[0, 1, 2].map((n) => <Chip key={"s" + n} on={v.snacks === n} onClick={() => set({ snacks: n })}>{n} snack{n === 1 ? "" : "s"}</Chip>)}
        </div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Cooking</div>
        <div style={chips}>{COOKING.map((x) => <Chip key={x.id} on={v.cooking === x.id} onClick={() => set({ cooking: x.id })}>{x.label}</Chip>)}</div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Grocery budget</div>
        <div style={chips}>{BUDGET.map((x) => <Chip key={x.id} on={v.budget === x.id} onClick={() => set({ budget: x.id })}>{x.label}</Chip>)}</div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Eating out</div>
        <div style={chips}>{EATING_OUT.map((x) => <Chip key={x.id} on={v.eatingOut === x.id} onClick={() => set({ eatingOut: x.id })}>{x.label}</Chip>)}</div>
        <div style={{ marginTop: 14, maxWidth: 420 }}><label style={lbl}>Supplements you take</label><input value={v.supplements || ""} onChange={(e) => set({ supplements: e.target.value.slice(0, 200) })} placeholder="Whey, creatine, multivitamin…" style={field} /></div>
        <div style={{ fontSize: 12.5, color: C.sub, margin: "14px 0 8px" }}>Anything to focus on? (optional)</div>
        <div style={chips}>{FOCUS_NUTRIENTS.map((a) => <Chip key={a} on={v.focusNutrients.includes(a)} onClick={() => set({ focusNutrients: toggle(v.focusNutrients, a) })}>{a}</Chip>)}</div>
      </Sec>

      <Sec title="Tell your coach more" hint="The more you share, the better the plan. Goal physiques, how you want to look and feel, meals you love or want to learn to make.">
        <div style={{ background: C.card, border: `1.5px solid ${C.mint}`, borderRadius: 16, padding: 12 }}>
          <textarea value={v.notes || ""} onChange={(e) => set({ notes: e.target.value.slice(0, 2000) })} rows={5}
            placeholder="e.g. Wedding in June. I want to look leaner and wider, bigger shoulders and arms. I love tacos and burrito bowls and want high-protein versions. I can't cook on weekdays."
            style={{ ...field, border: "none", background: "transparent", padding: 2, resize: "vertical", fontSize: 15 }} />
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
            {(v.photos || []).map((p, i) => (
              <div key={p.url} style={{ width: 84 }}>
                <div style={{ position: "relative", width: 84, height: 84 }}>
                  <img src={p.url} alt="" style={{ width: 84, height: 84, objectFit: "cover", borderRadius: 10 }} />
                  <button type="button" aria-label="Remove photo" onClick={() => set({ photos: (v.photos || []).filter((_, j) => j !== i) })}
                    style={{ position: "absolute", top: 3, right: 3, width: 22, height: 22, borderRadius: "50%", border: "none", background: "rgba(0,0,0,.7)", color: "#fff", cursor: "pointer", fontSize: 13 }}>×</button>
                </div>
                <div style={{ fontSize: 10.5, color: C.sub, marginTop: 3 }}>{p.kind}</div>
              </div>
            ))}
            {(v.photos || []).length < 6 && (
              <label style={{ width: 84, height: 84, borderRadius: 10, border: `1.5px dashed ${C.line2}`, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: C.soft, fontSize: 11, fontWeight: 700, cursor: "pointer", gap: 3 }}>
                <span style={{ fontSize: 22 }}>{uploading ? "…" : "📷"}</span>{uploading ? "Uploading" : "Add photo"}
                <input type="file" accept="image/*" multiple style={{ display: "none" }} onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
              </label>
            )}
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10, alignItems: "center" }}>
            <span style={{ fontSize: 12, color: C.sub }}>Next photo is a:</span>
            {PHOTO_KINDS.map((k) => <button key={k} type="button" onClick={() => setKind(k)} style={{ fontSize: 11.5, padding: "4px 10px", borderRadius: 99, cursor: "pointer", border: `1px solid ${kind === k ? C.mint : C.line2}`, background: kind === k ? C.ghost : "transparent", color: kind === k ? C.text : C.sub }}>{k}</button>)}
          </div>
          <div style={{ fontSize: 11.5, color: C.faint, marginTop: 8 }}>Photos are only used to build your plan. They&apos;re never shown on your profile.</div>
        </div>
      </Sec>

      {err && <div role="alert" style={{ color: "#FCA5A5", fontSize: 13.5, marginTop: 16 }}>{err}</div>}
      <button type="button" onClick={onSubmit} disabled={busy} style={{ ...btn(), marginTop: 22, opacity: busy ? 0.7 : 1 }}>
        {busy ? "Your coach is reading everything…" : "Review my plan"}
      </button>
      {busy && <div style={{ fontSize: 12.5, color: C.sub, textAlign: "center", marginTop: 8 }}>This takes about 20 seconds.</div>}
    </div>
  );
}

// ── Step 2: confirm ──────────────────────────────────────────────────────────
function Confirm({ s, onEdit, onConfirm, busy }: { s: CoachSummary; onEdit: () => void; onConfirm: () => void; busy: boolean }) {
  const li = (icon: string, text: string, i: number) => (
    <div key={i} style={{ display: "flex", gap: 10, fontSize: 14.5, lineHeight: 1.5, padding: "4px 0" }}><span aria-hidden>{icon}</span><span>{text}</span></div>
  );
  const box: React.CSSProperties = { background: C.card, border: `1px solid ${C.line}`, borderRadius: 16, padding: 14 };
  return (
    <div>
      <div style={{ fontSize: 12.5, color: C.sub }}>Step 2 of 2 · nothing is scheduled until you confirm</div>
      <h2 style={{ fontSize: 24, fontWeight: 900, margin: "4px 0 6px" }}>Here&apos;s how your coach will build it</h2>
      <div style={{ fontSize: 15, color: C.soft, fontWeight: 700 }}>{s.headline}</div>
      {s.photoNotes && <div style={{ ...box, marginTop: 12, fontSize: 13.5, color: "#C9D3CD", lineHeight: 1.5, borderColor: "#2E4A3A" }}>💬 {s.photoNotes}</div>}

      {s.phases?.length ? (
        <Sec title={`Your ${s.weeks}-week roadmap`}>
          <div style={box}>
            {s.phases.map((p, i) => (
              <div key={i} style={{ display: "flex", gap: 12, padding: "7px 0", borderTop: i ? `1px solid #1C2621` : "none" }}>
                <span style={{ fontSize: 12.5, color: C.soft, fontWeight: 800, minWidth: 74, flexShrink: 0 }}>Weeks {p.weeks}</span>
                <span style={{ fontSize: 14 }}><b>{p.name}</b><span style={{ color: C.sub }}> · {p.focus}</span></span>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 12.5, color: C.sub, marginTop: 6 }}>Same program every week. Each week your coach checks what you logged and adjusts weights, swaps and meals.</div>
        </Sec>
      ) : null}

      <Sec title="Training"><div style={box}>{s.training.map((t, i) => li("✓", t, i))}</div></Sec>

      {s.avoid?.length > 0 && (
        <Sec title="Won't recommend">
          <div style={chips}>{s.avoid.map((a, i) => <span key={i} title={a.why} style={{ padding: "8px 13px", borderRadius: 99, border: `1.5px solid ${C.redLine}`, background: "rgba(220,80,80,.10)", color: C.red, fontSize: 13.5, fontWeight: 700 }}>{a.name}</span>)}</div>
          <div style={{ fontSize: 13, color: C.sub, marginTop: 8, lineHeight: 1.5 }}>{s.avoid.map((a) => `${a.name}: ${a.why}`).join(" · ")}{s.avoidNote ? ` ${s.avoidNote}` : ""}</div>
        </Sec>
      )}

      <Sec title="Foods it will recommend">
        <div style={box}>
          {s.foods.map((t, i) => li("✓", t, i))}
          {s.never?.length > 0 && li("✕", `Never: ${s.never.join(", ")}`, 99)}
          {li("📖", "Every meal comes with a recipe, and you get a grocery list for the week", 100)}
        </div>
      </Sec>

      <Sec title="Daily targets">
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 8 }}>
          {([["Calories", `${s.targets.calories.toLocaleString()}`], ["Protein", `${s.targets.protein} g`], ["Carbs", `${s.targets.carbs} g`], ["Fat", `${s.targets.fat} g`]] as const).map(([l, val]) => (
            <div key={l} style={{ ...box, padding: "10px 12px" }}><div style={{ fontSize: 11.5, color: C.sub }}>{l}</div><div style={{ fontSize: 20, fontWeight: 900, marginTop: 2 }}>{val}</div></div>
          ))}
        </div>
        {s.micros?.length > 0 && (
          <div style={{ ...box, marginTop: 8 }}>
            <div style={{ fontSize: 12, color: C.sub, marginBottom: 4 }}>Micronutrients it will push</div>
            {s.micros.map((m, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 12, fontSize: 14, padding: "7px 0", borderTop: i ? `1px solid #1C2621` : "none" }}>
                <span>{m.name}</span><span style={{ color: C.sub, textAlign: "right" }}>{m.target}{m.why ? ` · ${m.why}` : ""}</span>
              </div>
            ))}
          </div>
        )}
      </Sec>

      <div style={{ fontSize: 12, color: C.faint, marginTop: 14 }}>General fitness and nutrition guidance, not medical advice.</div>
      <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
        <button type="button" onClick={onEdit} disabled={busy} style={{ ...btn(false), flex: 1 }}>Edit answers</button>
        <button type="button" onClick={onConfirm} disabled={busy} style={{ ...btn(), flex: 2 }}>Confirm and build my plan</button>
      </div>
    </div>
  );
}

// ── Step 3: the plan ─────────────────────────────────────────────────────────
function PlanView({ plan, onRebuild }: { plan: any; onRebuild: () => void }) {
  const router = useRouter();
  const days: PlanDay[] = plan.days || [];
  const s: CoachSummary | null = plan.summary || null;
  const today = localDate();
  const todayIdx = Math.max(0, days.findIndex((d) => d.date === today));
  const [sel, setSel] = useState(todayIdx);
  const [showGroceries, setShowGroceries] = useState(false);
  const weekNum = Number(plan.week_num) || 1;
  const total = Number(plan.weeks) || Number(s?.weeks) || 1;
  const phase = (s?.phases || []).find((p) => { const [a, b] = String(p.weeks).split("-").map((x) => parseInt(x)); return weekNum >= a && weekNum <= (b || a); });
  const change = ((plan.changes || []) as PlanChange[]).filter((c) => c.week === weekNum).slice(-1)[0];
  const d = days[sel];
  const totals = (d?.meals || []).reduce((a, m) => ({ k: a.k + m.kcal, p: a.p + m.protein }), { k: 0, p: 0 });
  const groceries = useMemo(() => groceryList(days), [days]);

  const logIt = () => {
    if (!d) return;
    try { sessionStorage.setItem("__ai_plan_day", JSON.stringify({ label: d.title, focus: d.focus, exercises: d.exercises })); } catch {}
    router.push("/post?fromPlan=1");
  };

  return (
    <div>
      <div style={{ fontSize: 12.5, color: C.sub }}>Week {weekNum} of {total}{phase ? ` · ${phase.name}` : ""} · week of {new Date(days[0]?.date + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>
      <h2 style={{ fontSize: 24, fontWeight: 900, margin: "4px 0 4px" }}>{s?.headline || "Your plan"}</h2>
      <div style={{ height: 6, borderRadius: 6, background: C.line, overflow: "hidden", marginTop: 8 }}><div style={{ height: "100%", width: `${Math.round((weekNum / total) * 100)}%`, background: C.mint }} /></div>
      {change && weekNum > 1 && (
        <div style={{ marginTop: 12, padding: 14, borderRadius: 14, background: C.card, border: `1.5px solid ${C.mint}` }}>
          <div style={{ fontWeight: 900, fontSize: 14.5 }}>🔄 What changed this week</div>
          {change.notes.map((n, i) => <div key={i} style={{ fontSize: 13.5, color: "#C9D3CD", marginTop: 5, lineHeight: 1.45 }}>• {n}</div>)}
        </div>
      )}
      {phase && <div style={{ fontSize: 13, color: C.sub, marginTop: 10 }}>This phase: {phase.focus}</div>}
      {s && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))", gap: 8, marginTop: 12 }}>
          {([["Calories", s.targets.calories.toLocaleString()], ["Protein", `${s.targets.protein} g`], ["Carbs", `${s.targets.carbs} g`], ["Fat", `${s.targets.fat} g`]] as const).map(([l, val]) => (
            <div key={l} style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: "8px 11px" }}><div style={{ fontSize: 11, color: C.sub }}>{l} / day</div><div style={{ fontSize: 17, fontWeight: 900 }}>{val}</div></div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: 6, overflowX: "auto", marginTop: 16, paddingBottom: 4 }}>
        {days.map((x, i) => {
          const on = i === sel;
          return (
            <button key={x.date} type="button" onClick={() => setSel(i)} style={{
              flex: "1 0 64px", minWidth: 64, padding: "8px 4px", borderRadius: 12, cursor: "pointer", fontFamily: "inherit",
              border: `1.5px solid ${on ? C.mint : C.line}`, background: on ? C.ghost : C.card, color: on ? C.text : C.sub,
            }}>
              <div style={{ fontSize: 12, fontWeight: 800 }}>{DOW[dowOf(x.date)]}{x.date === today ? " ·" : ""}</div>
              <div style={{ fontSize: 11, marginTop: 2, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{x.type === "rest" ? "Rest" : x.title}</div>
            </button>
          );
        })}
      </div>

      {d && (
        <div style={{ marginTop: 14 }}>
          <div style={{ background: C.card, border: `1.5px solid ${d.type === "rest" ? C.line : C.mint}`, borderRadius: 16, padding: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 10 }}>
              <div style={{ fontSize: 17, fontWeight: 900 }}>{d.type === "rest" ? "Rest and recover" : d.title}</div>
              {d.minutes ? <span style={{ fontSize: 12, color: C.soft, fontWeight: 800 }}>{d.minutes} min</span> : null}
            </div>
            {d.focus && <div style={{ fontSize: 13, color: C.sub, marginTop: 2 }}>{d.focus}</div>}
            {d.warmup && <div style={{ fontSize: 13, color: C.sub, marginTop: 8 }}>Warm-up: {d.warmup}</div>}
            {d.exercises.map((e, i) => (
              <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 10, padding: "9px 0", borderTop: `1px solid #1C2621`, marginTop: i ? 0 : 8 }}>
                <div style={{ minWidth: 0 }}><div style={{ fontSize: 14.5, fontWeight: 700 }}>{e.name}</div>{e.notes && <div style={{ fontSize: 12, color: C.faint, marginTop: 1 }}>{e.notes}</div>}</div>
                <div style={{ fontSize: 13, color: C.sub, textAlign: "right", flexShrink: 0 }}>{e.sets} × {e.reps}{e.weight ? ` @ ${e.weight}` : ""}{e.rest ? <div style={{ fontSize: 11.5, color: C.faint }}>rest {e.rest}</div> : null}</div>
              </div>
            ))}
            {(d.cardio || []).map((c, i) => <div key={"c" + i} style={{ fontSize: 14, padding: "8px 0", borderTop: `1px solid #1C2621` }}>🏃 {c.type} · {c.minutes} min{c.notes ? <span style={{ color: C.sub }}> · {c.notes}</span> : null}</div>)}
            {d.tip && <div style={{ fontSize: 13, color: C.soft, marginTop: 10 }}>💡 {d.tip}</div>}
            {d.exercises.length > 0 && <button type="button" onClick={logIt} style={{ ...btn(), marginTop: 12 }}>Log this workout</button>}
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginTop: 20 }}>
            <div style={{ fontSize: 12, fontWeight: 900, letterSpacing: 1, textTransform: "uppercase", color: C.soft }}>Meals</div>
            <div style={{ fontSize: 12.5, color: C.sub }}>{totals.k.toLocaleString()} kcal · {totals.p} g protein</div>
          </div>
          {d.meals.map((m, i) => <MealCard key={i} m={m} />)}
        </div>
      )}

      <button type="button" onClick={() => setShowGroceries((x) => !x)} style={{ ...btn(false), marginTop: 18 }}>🛒 {showGroceries ? "Hide" : "Show"} this week&apos;s grocery list</button>
      {showGroceries && (
        <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 14, padding: "10px 14px", marginTop: 8, columnWidth: 220, fontSize: 13.5, lineHeight: 1.7 }}>
          {groceries.map((g, i) => <div key={i}>☐ {g}</div>)}
        </div>
      )}
      <button type="button" onClick={onRebuild} style={{ background: "none", border: "none", color: C.sub, fontSize: 13, fontWeight: 700, cursor: "pointer", marginTop: 18, padding: 0 }}>Change my answers and rebuild</button>
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function AiCoachPage() {
  const { user } = useAuth();
  const [step, setStep] = useState<"loading" | "intake" | "confirm" | "building" | "plan" | "assessing" | "complete">("loading");
  const [intake, setIntake] = useState<CoachIntake>(DEFAULT_INTAKE);
  const [summary, setSummary] = useState<CoachSummary | null>(null);
  const [plan, setPlan] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!user) return;
    (async () => {
      const r = await coachApi("get", { today: localDate() });
      let base: CoachIntake = { ...DEFAULT_INTAKE, ...(r.intake || {}) };
      if (!r.intake) {
        // First time: pre-fill body stats from Stats → Body.
        const { data } = await (supabase.from("users") as any).select("body_weight_lbs,height_in,date_of_birth,biological_sex").eq("id", user.id).single();
        if (data) {
          const yrs = data.date_of_birth ? Math.floor((Date.now() - new Date(data.date_of_birth).getTime()) / 31557600000) : null;
          base = { ...base, heightIn: data.height_in || null, weightLb: data.body_weight_lbs ? Math.round(data.body_weight_lbs) : null,
            age: yrs && yrs > 10 && yrs < 100 ? yrs : null, sex: data.biological_sex === "male" || data.biological_sex === "female" ? data.biological_sex : "unspecified" };
        }
      }
      setIntake(base);
      if (r.plan && r.complete) {
        // Finished the whole plan — close it out.
        await coachApi("assess", { today: localDate() });
        setStep("complete");
      } else if (r.plan && r.due) {
        // New week: weekly check-in adjusts the plan (doesn't rebuild it).
        setStep("assessing");
        const a = await coachApi("assess", { today: localDate() });
        const p = a.plan || r.plan;
        setPlan(p); setSummary(p.summary || null); setStep("plan");
      } else if (r.plan) { setPlan(r.plan); setSummary(r.plan.summary || null); setStep("plan"); }
      else setStep("intake");
    })();
  }, [user]);

  const review = async () => {
    if (!intake.goal) { setErr("Pick your main goal first."); window.scrollTo({ top: 0, behavior: "smooth" }); return; }
    if (intake.planWeeks == null && !weeksUntil(intake.eventDate)) { setErr("Pick how long you want the plan to run."); return; }
    setBusy(true); setErr("");
    const r = await coachApi("summary", { intake });
    setBusy(false);
    if (r.error || !r.summary) { setErr(r.error || "The coach couldn't read that. Try again."); return; }
    setSummary(r.summary); setStep("confirm"); window.scrollTo({ top: 0 });
  };

  const build = useCallback(async (useSummary: CoachSummary, useIntake: CoachIntake) => {
    setStep("building"); setErr(""); setProgress(0); window.scrollTo({ top: 0 });
    const start = localDate();
    const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
    const jobs = dates.flatMap((date, index) => (["workout", "meals"] as const).map((part) => ({ date, index, part })));
    const results: Record<string, any> = {};
    let done = 0;
    const run = async (j: typeof jobs[number]) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await coachApi("day", { intake: useIntake, summary: useSummary, date: j.date, index: j.index, part: j.part });
        if (r.day) { results[`${j.date}:${j.part}`] = r.day; break; }
        if (r.error && /limit/i.test(r.error)) throw new Error(r.error);
      }
      done++; setProgress(done / jobs.length);
    };
    try {
      // 4 at a time keeps it quick without flooding the AI.
      const queue = [...jobs];
      await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await run(queue.shift()!); }));
      const days: PlanDay[] = dates.map((date) => {
        const w = results[`${date}:workout`], m = results[`${date}:meals`];
        const slot = useSummary.split.find((x) => x.day === dowOf(date));
        return {
          date, type: w?.type || slot?.type || "rest", title: w?.title || slot?.title || "Rest", focus: w?.focus || "", minutes: w?.minutes || slot?.minutes || 0,
          warmup: w?.warmup || "", tip: w?.tip || "", exercises: w?.exercises || [], cardio: w?.cardio || [], meals: m?.meals || [],
        };
      });
      const missing = days.filter((x) => !x.meals.length || (x.type === "lift" && !x.exercises.length)).length;
      if (missing > 2) throw new Error("The coach had trouble building a few days. Try again.");
      const r = await coachApi("save", { summary: useSummary, intake: useIntake, days });
      if (r.error || !r.plan) throw new Error(r.error || "Couldn't save your plan.");
      setPlan(r.plan); setStep("plan");
    } catch (e: any) {
      setErr(e?.message || "Something went wrong."); setStep("confirm");
    }
  }, []);

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text }}>
      <div style={{ maxWidth: 720, margin: "0 auto", padding: "22px 18px 120px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 44, height: 44, borderRadius: 14, background: C.green, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22 }}>🤖</div>
          <div>
            <div style={{ fontSize: 22, fontWeight: 900 }}>AI Coach</div>
            <div style={{ fontSize: 13, color: C.sub }}>Workouts and nutrition built for you, adjusted as you log</div>
          </div>
        </div>

        {step === "loading" && <div style={{ color: C.sub, textAlign: "center", marginTop: 60 }}>Loading…</div>}
        {step === "intake" && <Intake value={intake} onChange={setIntake} onSubmit={review} busy={busy} err={err} />}
        {step === "confirm" && summary && (
          <div style={{ marginTop: 18 }}>
            {err && <div role="alert" style={{ color: "#FCA5A5", fontSize: 13.5, marginBottom: 12 }}>{err}</div>}
            <Confirm s={summary} busy={busy} onEdit={() => { setStep("intake"); window.scrollTo({ top: 0 }); }} onConfirm={() => build(summary, intake)} />
          </div>
        )}
        {step === "building" && (
          <div style={{ textAlign: "center", marginTop: 60 }}>
            <div style={{ fontSize: 44 }}>🧠</div>
            <div style={{ fontSize: 20, fontWeight: 900, marginTop: 8 }}>Building your week</div>
            <div style={{ fontSize: 14, color: C.sub, marginTop: 6 }}>Workouts, meals and recipes for all 7 days. About a minute.</div>
            <div style={{ height: 8, borderRadius: 8, background: C.line, overflow: "hidden", maxWidth: 360, margin: "18px auto 0" }}>
              <div style={{ height: "100%", width: `${Math.round(progress * 100)}%`, background: C.mint, transition: "width .3s" }} />
            </div>
            <div style={{ fontSize: 12.5, color: C.sub, marginTop: 8 }}>{Math.round(progress * 100)}%</div>
          </div>
        )}
        {step === "assessing" && (
          <div style={{ textAlign: "center", marginTop: 60 }}>
            <div style={{ fontSize: 44 }}>🔄</div>
            <div style={{ fontSize: 20, fontWeight: 900, marginTop: 8 }}>Weekly check-in</div>
            <div style={{ fontSize: 14, color: C.sub, marginTop: 6 }}>Your coach is looking at last week and fine-tuning this week. About 20 seconds.</div>
          </div>
        )}
        {step === "complete" && (
          <div style={{ textAlign: "center", marginTop: 50 }}>
            <div style={{ fontSize: 48 }}>🏁</div>
            <div style={{ fontSize: 22, fontWeight: 900, marginTop: 8 }}>You finished your plan!</div>
            <div style={{ fontSize: 14, color: C.sub, marginTop: 6, maxWidth: 420, marginLeft: "auto", marginRight: "auto" }}>Start a new one whenever you&apos;re ready. Your answers are saved, so just update anything that changed.</div>
            <button type="button" onClick={() => { setStep("intake"); window.scrollTo({ top: 0 }); }} style={{ ...btn(), maxWidth: 360, marginTop: 18 }}>Start a new plan</button>
          </div>
        )}
        {step === "plan" && plan && (
          <div style={{ marginTop: 18 }}>
            {err && <div role="alert" style={{ color: "#FCA5A5", fontSize: 13.5, marginBottom: 12 }}>{err}</div>}
            <PlanView plan={plan} onRebuild={() => { setStep("intake"); window.scrollTo({ top: 0 }); }} />
          </div>
        )}
      </div>
    </div>
  );
}
