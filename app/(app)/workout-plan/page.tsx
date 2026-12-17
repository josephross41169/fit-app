"use client";
import { useState, useCallback, useEffect, CSSProperties } from "react";
import { generatePlan, swapExercise, levelForExperience, Goal, Level, Sex, Injury, Experience, TrainingFor, PlanConfig, WeeklyPlan, PlannedExercise, TrainingDay, ExtraSession } from "@/lib/workoutPlanner";
import { Equipment, EQUIPMENT_TYPES } from "@/lib/exercises";
import { getExerciseImage } from "@/lib/exerciseImages";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";

// ── Design tokens ──────────────────────────────────────────────────────────────
const C = {
  purple:     "#1F5F3F",
  purpleDark: "#3E9E74",
  purpleBg:   "rgba(46,125,84,0.14)",
  purpleMid:  "#1E3D34",
  gold:       "#F5A623",
  green:      "#10B981",
  red:        "#EF4444",
  bg:         "#0E1311",
  card:       "#111111",
  border:     "#161D19",
  text:       "#F0F0F0",
  sub:        "#9CA3AF",
};

// ── Goal metadata ──────────────────────────────────────────────────────────────
const GOALS: { value: Goal; label: string; desc: string; emoji: string }[] = [
  { value: "strength",    label: "Strength",    desc: "Lift heavier, build raw power",       emoji: "🏋️" },
  { value: "hypertrophy", label: "Build Muscle", desc: "Maximize size and definition",        emoji: "💪" },
  { value: "fat_loss",    label: "Fat Loss",    desc: "Burn fat, preserve muscle",            emoji: "🔥" },
  { value: "endurance",   label: "Endurance",   desc: "Go longer, move better",               emoji: "⚡" },
  { value: "athletic",    label: "Athletic",    desc: "Power, speed, and functional strength", emoji: "🎯" },
];

const EXPERIENCES: { value: Experience; label: string; desc: string }[] = [
  { value: "new",          label: "New",          desc: "Never lifted or under 6 months" },
  { value: "novice",       label: "Novice",       desc: "6-12 months, still learning form" },
  { value: "intermediate", label: "Intermediate", desc: "1-3 years, train consistently" },
  { value: "advanced",     label: "Advanced",     desc: "3-5 years, follow programs" },
  { value: "elite",        label: "Elite",        desc: "5+ years or compete" },
];

const TRAINING_FOR: { value: TrainingFor; label: string; emoji: string }[] = [
  { value: "none",         label: "Just getting fit", emoji: "✨" },
  { value: "5k_10k",       label: "5K / 10K",         emoji: "🏃" },
  { value: "marathon",     label: "Half / Marathon",  emoji: "🛣️" },
  { value: "powerlifting", label: "Powerlifting meet", emoji: "🏋️" },
  { value: "bodybuilding", label: "Bodybuilding show", emoji: "🪞" },
  { value: "hyrox",        label: "Hyrox / CrossFit", emoji: "🔥" },
  { value: "team_sport",   label: "Team sport season", emoji: "🏈" },
  { value: "hiking",       label: "Hiking trip",      emoji: "🥾" },
  { value: "event",        label: "Wedding / event",  emoji: "🎉" },
];

const WEEKS_OUT: { value: number | null; label: string }[] = [
  { value: 4,    label: "≤ 4 weeks" },
  { value: 8,    label: "~8 weeks" },
  { value: 12,   label: "~12 weeks" },
  { value: 16,   label: "16+ weeks" },
  { value: null, label: "No date" },
];

const DAYS_OPTIONS: { value: 3 | 4 | 5 | 6; label: string }[] = [
  { value: 3, label: "3 days" },
  { value: 4, label: "4 days" },
  { value: 5, label: "5 days" },
  { value: 6, label: "6 days" },
];

const SEX_OPTIONS: { value: Sex; label: string }[] = [
  { value: "male",   label: "Male" },
  { value: "female", label: "Female" },
  { value: "other",  label: "Prefer not to say" },
];

const MINUTES_OPTIONS: { value: number; label: string }[] = [
  { value: 30, label: "30 min" },
  { value: 45, label: "45 min" },
  { value: 60, label: "60 min" },
  { value: 75, label: "75 min" },
  { value: 90, label: "90 min" },
];

const INJURY_OPTIONS: { value: Injury; label: string }[] = [
  { value: "knee",       label: "Knee" },
  { value: "shoulder",   label: "Shoulder" },
  { value: "lower_back", label: "Lower back" },
  { value: "elbow",      label: "Elbow" },
  { value: "wrist",      label: "Wrist" },
  { value: "neck",       label: "Neck" },
  { value: "hip",        label: "Hip" },
  { value: "ankle",      label: "Ankle" },
];

// Equipment groups for UI
const EQUIPMENT_GROUPS = [
  { label: "🏋️ Full Gym",    items: ["Barbell", "Dumbbell", "Cable", "Machine", "Smith Machine", "EZ Bar", "Trap Bar"] as Equipment[] },
  { label: "🏠 Home Gym",    items: ["Barbell", "Dumbbell", "Kettlebell", "Resistance Band", "Pull-up Bar"] as Equipment[] },
  { label: "🤸 Bodyweight",  items: ["Bodyweight", "Pull-up Bar"] as Equipment[] },
  { label: "🎽 Dumbbells Only", items: ["Dumbbell", "Bodyweight"] as Equipment[] },
];

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const CATEGORY_COLORS: Record<string, string> = {
  Chest: "#EC4899", Back: "#3B82F6", Shoulders: "#1F5F3F",
  Biceps: "#F59E0B", Triceps: "#EF4444", Legs: "#10B981",
  Glutes: "#F97316", Core: "#6366F1", "Full Body": "#1F5F3F",
  Olympic: "#A7DCC4", Cardio: "#34D399", Forearms: "#D97706",
};

// ── Sub-components ─────────────────────────────────────────────────────────────

function CategoryBadge({ cat }: { cat: string }) {
  return (
    <span style={{
      fontSize: 10, fontWeight: 700, padding: "2px 7px",
      borderRadius: 999, background: `${CATEGORY_COLORS[cat] ?? C.purple}22`,
      color: CATEGORY_COLORS[cat] ?? "#4A9D6E", letterSpacing: "0.03em",
    }}>{cat}</span>
  );
}

function ExerciseRow({ ex, idx, onRecycle }: { ex: PlannedExercise; idx: number; onRecycle?: () => void }) {
  const [open, setOpen] = useState(false);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgState, setImgState] = useState<"idle" | "loading" | "loaded" | "missing">("idle");
  const [recycling, setRecycling] = useState(false);

  // Lazy-fetch the image only the first time the row is opened.
  // Image is keyed on ex.name so re-fetches when the exercise gets swapped.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // Reset state when name changes (recycle event) so the new exercise
    // gets its own image fetch
    setImgState("loading");
    setImgUrl(null);
    getExerciseImage(ex.name)
      .then(url => {
        if (cancelled) return;
        if (url) {
          setImgUrl(url);
          setImgState("loaded");
        } else {
          setImgState("missing");
        }
      })
      .catch(() => {
        if (!cancelled) setImgState("missing");
      });
    return () => { cancelled = true; };
  }, [open, ex.name]);

  function handleRecycle(e: React.MouseEvent) {
    e.stopPropagation();
    if (!onRecycle || recycling) return;
    setRecycling(true);
    onRecycle();
    // Brief flash so the user sees the change took effect
    setTimeout(() => setRecycling(false), 400);
  }

  return (
    <div style={{ borderRadius: 10, background: "#161616", marginBottom: 6, overflow: "hidden", transition: "opacity 0.2s", opacity: recycling ? 0.5 : 1 }}>
      <button
        onClick={() => setOpen(o => !o)}
        style={{
          width: "100%", display: "grid",
          gridTemplateColumns: onRecycle ? "28px 1fr auto auto auto auto" : "28px 1fr auto auto auto",
          gap: 8, alignItems: "center",
          padding: "10px 12px", background: "none", border: "none",
          cursor: "pointer", textAlign: "left",
        }}
      >
        <span style={{ color: C.sub, fontSize: 12, fontWeight: 700 }}>{idx + 1}</span>
        <div style={{ minWidth: 0 }}>
          <div style={{ color: C.text, fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ex.name}</div>
          <CategoryBadge cat={ex.category} />
        </div>
        <span style={{ color: C.gold, fontSize: 13, fontWeight: 700, whiteSpace: "nowrap" }}>{ex.sets}×{ex.reps}</span>
        <span style={{ color: C.sub, fontSize: 11, whiteSpace: "nowrap" }}>{ex.rest}</span>
        {/* Recycle / swap button — picks a different exercise from the same
            muscle group. Stops propagation so the row doesn't expand on tap. */}
        {onRecycle && (
          <span
            onClick={handleRecycle}
            title="Swap for a different exercise"
            style={{
              display: "inline-flex", alignItems: "center", justifyContent: "center",
              width: 28, height: 28, borderRadius: 8,
              background: "rgba(46,125,84,0.15)",
              border: "1px solid rgba(46,125,84,0.35)",
              fontSize: 13, cursor: "pointer",
            }}>
            🔄
          </span>
        )}
        <span style={{ color: C.sub, fontSize: 11 }}>{open ? "▲" : "▼"}</span>
      </button>
      {open && (
        <div style={{ padding: "0 12px 12px", borderTop: `1px solid ${C.border}` }}>
          {/* Exercise image — only renders if wger had a match for this exercise */}
          {imgState === "loading" && (
            <div style={{
              marginTop: 10, height: 140, borderRadius: 8,
              background: "linear-gradient(90deg, #161D19 0%, #222 50%, #161D19 100%)",
              backgroundSize: "200% 100%",
              animation: "shimmer 1.4s ease-in-out infinite",
            }} />
          )}
          {imgState === "loaded" && imgUrl && (
            <div style={{
              marginTop: 10, borderRadius: 8, overflow: "hidden",
              background: "#fff", border: `1px solid ${C.border}`,
              display: "flex", justifyContent: "center", alignItems: "center",
              maxHeight: 200,
            }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imgUrl}
                alt={ex.name}
                loading="lazy"
                style={{ maxWidth: "100%", maxHeight: 200, objectFit: "contain", display: "block" }}
              />
            </div>
          )}
          {/* If image is missing we show nothing — keeps the UI clean */}

          <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 8 }}>
            {ex.muscles.map(m => (
              <span key={m} style={{ fontSize: 10, color: C.sub, background: "#222", borderRadius: 4, padding: "2px 6px" }}>{m}</span>
            ))}
          </div>
          <div style={{ marginTop: 6, fontSize: 11, color: C.sub }}>
            Equipment: <span style={{ color: C.text }}>{ex.equipment}</span>
          </div>
          {ex.notes && <div style={{ marginTop: 4, fontSize: 11, color: C.sub }}>{ex.notes}</div>}
        </div>
      )}
    </div>
  );
}

function DayCard({ day, isRest, extra, onRecycleExercise }: { day?: TrainingDay; isRest: boolean; dayNum: number; extra?: ExtraSession; onRecycleExercise?: (exIdx: number) => void }) {
  const [expanded, setExpanded] = useState(false);
  const router = useRouter();
  // FIT-83: confirm this day → open Post Workout with exactly these exercises,
  // ready to edit (add/remove exercises, change sets, reps and weights).
  const logThisDay = () => {
    if (!day) return;
    try { sessionStorage.setItem("__ai_plan_day", JSON.stringify(day)); } catch {}
    router.push("/post?fromPlan=1");
  };
  if ((isRest || !day) && extra) {
    return (
      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: "14px 16px", display: "flex", gap: 12, alignItems: "center" }}>
        <div style={{ width: 42, height: 42, borderRadius: 12, flexShrink: 0, background: "rgba(245,166,35,0.10)", border: "1.5px solid rgba(245,166,35,0.45)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18 }}>{extra.emoji}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: C.text, fontSize: 15, fontWeight: 700 }}>{extra.title}</div>
          <div style={{ color: C.sub, fontSize: 12, marginTop: 2, lineHeight: 1.4 }}>{extra.detail}</div>
        </div>
        <div style={{ fontSize: 10, fontWeight: 800, color: C.gold, textTransform: "uppercase", flexShrink: 0 }}>No lifting</div>
      </div>
    );
  }
  if (isRest || !day) {
    return (
      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, padding: "16px", opacity: 0.5 }}>
        <div style={{ color: C.sub, fontSize: 12, fontWeight: 700, textTransform: "uppercase" }}>Rest Day</div>
        <div style={{ color: C.sub, fontSize: 11, marginTop: 4 }}>Recovery is training too</div>
      </div>
    );
  }
  return (
    <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 14, overflow: "hidden" }}>
      <button
        onClick={() => setExpanded(o => !o)}
        style={{
          width: "100%", display: "flex", alignItems: "center", gap: 12,
          padding: "16px", background: "none", border: "none", cursor: "pointer", textAlign: "left",
        }}
      >
        <div style={{
          width: 42, height: 42, borderRadius: 12, flexShrink: 0,
          background: C.purpleBg, border: `1.5px solid ${C.purple}`,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: 18,
        }}>
          {day.label.includes("Push") ? "🔺" : day.label.includes("Pull") ? "🔻" : day.label.includes("Leg") ? "🦵" : day.label.includes("Upper") ? "💪" : day.label.includes("Full") ? "⚡" : "🏋️"}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: C.text, fontSize: 15, fontWeight: 700 }}>{day.label}</div>
          <div style={{ color: C.sub, fontSize: 11, marginTop: 2 }}>{day.focus}</div>
        </div>
        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <div style={{ color: "#4A9D6E", fontSize: 12, fontWeight: 700 }}>{day.exercises.length} exercises</div>
          <div style={{ color: C.sub, fontSize: 11 }}>~{day.estimatedMinutes} min</div>
        </div>
        <span style={{ color: C.sub, fontSize: 12, marginLeft: 4 }}>{expanded ? "▲" : "▼"}</span>
      </button>
      {expanded && (
        <div style={{ padding: "0 12px 12px", borderTop: `1px solid ${C.border}` }}>
          <div style={{ paddingTop: 12 }}>
            {day.exercises.map((ex, i) => (
              <ExerciseRow
                key={ex.name + i}
                ex={ex}
                idx={i}
                onRecycle={onRecycleExercise ? () => onRecycleExercise(i) : undefined}
              />
            ))}
            {day.finisher && (
              <div style={{ marginTop: 8, padding: "10px 12px", borderRadius: 10, background: "rgba(245,166,35,0.08)", border: "1px solid rgba(245,166,35,0.35)" }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: C.gold, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 3 }}>🔥 Finisher</div>
                <div style={{ fontSize: 12, color: C.text, lineHeight: 1.45 }}>{day.finisher}</div>
              </div>
            )}
            <button onClick={logThisDay} style={{
              width: "100%", marginTop: 10, padding: "12px", borderRadius: 12, border: "none", cursor: "pointer",
              background: "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: "#fff", fontSize: 14, fontWeight: 800,
            }}>
              ✓ Use this workout → Log it
            </button>
            <div style={{ fontSize: 11, color: C.sub, textAlign: "center", marginTop: 6 }}>Opens Post Workout with these exercises. Add, remove or change sets and weights there.</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main Page ──────────────────────────────────────────────────────────────────

export default function WorkoutPlanPage() {
  const [goal, setGoal] = useState<Goal>("hypertrophy");
  const [experience, setExperience] = useState<Experience>("intermediate");
  const level: Level = levelForExperience(experience);
  const [returning, setReturning] = useState(false);
  const [secondaryGoal, setSecondaryGoal] = useState<Goal | null>(null);
  const [trainingFor, setTrainingFor] = useState<TrainingFor>("none");
  const [weeksOut, setWeeksOut] = useState<number | null>(null);
  const [days, setDays] = useState<3 | 4 | 5 | 6>(4);
  const [equipment, setEquipment] = useState<Equipment[]>(["Barbell", "Dumbbell", "Cable", "Machine", "Smith Machine", "EZ Bar"]);
  const [plan, setPlan] = useState<WeeklyPlan | null>(null);
  const [generating, setGenerating] = useState(false);
  const [activeEquipGroup, setActiveEquipGroup] = useState<string>("🏋️ Full Gym");

  // ── Personalization (all optional) ──
  const [sex, setSex] = useState<Sex | "">("");
  const [age, setAge] = useState<string>("");
  const [heightFt, setHeightFt] = useState<string>("");
  const [heightIn, setHeightIn] = useState<string>("");
  const [weightLb, setWeightLb] = useState<string>("");
  const [minutes, setMinutes] = useState<number | null>(null);
  const [injuries, setInjuries] = useState<Injury[]>([]);

  // ── Autofill from Stats → Body ──
  // If the user saved Advanced Body Metrics on the Stats page, prefill the
  // matching fields here (only if still empty) so they don't enter the same
  // numbers twice. Everything stays editable — this is a starting point.
  const { user } = useAuth();
  const [autofilledFromStats, setAutofilledFromStats] = useState(false);
  useEffect(() => {
    if (!user) return;
    let alive = true;
    (async () => {
      const { data } = await supabase
        .from("users")
        .select("body_weight_lbs,height_in,date_of_birth,biological_sex")
        .eq("id", user.id)
        .single();
      if (!alive || !data) return;
      let any = false;
      if (data.biological_sex === "male" || data.biological_sex === "female") {
        setSex(prev => prev || (data.biological_sex as Sex));
        any = true;
      }
      if (data.date_of_birth) {
        const dob = new Date(data.date_of_birth);
        const yrs = Math.floor((Date.now() - dob.getTime()) / 31557600000);
        if (!isNaN(yrs) && yrs > 10 && yrs < 100) {
          setAge(prev => prev || String(yrs));
          any = true;
        }
      }
      if (data.height_in && data.height_in > 0) {
        setHeightFt(prev => prev || String(Math.floor(data.height_in / 12)));
        setHeightIn(prev => prev || String(Math.round(data.height_in % 12)));
        any = true;
      }
      if (data.body_weight_lbs && data.body_weight_lbs > 0) {
        setWeightLb(prev => prev || String(Math.round(data.body_weight_lbs)));
        any = true;
      }
      if (any) setAutofilledFromStats(true);
    })();
    return () => { alive = false; };
  }, [user]);

  // Restore the most recent plan from localStorage on mount so users see
  // their last generated plan when they return to this page (instead of
  // having to re-generate).
  useEffect(() => {
    try {
      const raw = localStorage.getItem("fit_ai_plan");
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved?.plan) setPlan(saved.plan);
      }
    } catch { /* ignore corrupt cache */ }
  }, []);

  const handleEquipGroup = (groupLabel: string, items: Equipment[]) => {
    setActiveEquipGroup(groupLabel);
    setEquipment(items);
  };

  const toggleEquipment = (eq: Equipment) => {
    setEquipment(prev =>
      prev.includes(eq) ? prev.filter(e => e !== eq) : [...prev, eq]
    );
    setActiveEquipGroup("Custom");
  };

  const generate = useCallback(() => {
    setGenerating(true);
    setTimeout(() => {
      const totalIn = (parseInt(heightFt) || 0) * 12 + (parseInt(heightIn) || 0);
      const lb = parseFloat(weightLb) || 0;
      const ageNum = parseInt(age) || 0;
      const config: PlanConfig = {
        goal, level, daysPerWeek: days, equipment,
        sex: sex || undefined,
        age: ageNum > 0 ? ageNum : undefined,
        heightCm: totalIn > 0 ? Math.round(totalIn * 2.54) : undefined,
        weightKg: lb > 0 ? Math.round(lb * 0.453592) : undefined,
        minutesPerSession: minutes || undefined,
        injuries: injuries.length > 0 ? injuries : undefined,
        experience,
        returningFromBreak: returning || undefined,
        secondaryGoal: secondaryGoal && secondaryGoal !== goal ? secondaryGoal : undefined,
        trainingFor,
        weeksOut: trainingFor !== "none" && weeksOut ? weeksOut : undefined,
      };
      const newPlan = generatePlan(config);
      setPlan(newPlan);
      setGenerating(false);
      // Persist for the Post page to read. Saved with a timestamp so we
      // could later show "Generated 2 days ago" or expire stale plans.
      try {
        localStorage.setItem("fit_ai_plan", JSON.stringify({
          plan: newPlan,
          generatedAt: Date.now(),
        }));
      } catch { /* localStorage might be full or disabled */ }
    }, 600);
  }, [goal, level, days, equipment, sex, age, heightFt, heightIn, weightLb, minutes, injuries, experience, returning, secondaryGoal, trainingFor, weeksOut]);

  // Swap a single exercise in a single training day for a different one
  // from the same muscle group. Updates state AND localStorage so the
  // change survives page reload. Excludes other exercises in the same day
  // so the swap doesn't pick a duplicate.
  const handleRecycleExercise = useCallback((dayNum: number, exIdx: number) => {
    setPlan(prev => {
      if (!prev) return prev;
      const dayIdx = prev.days.findIndex(d => d.dayNum === dayNum);
      if (dayIdx < 0) return prev;
      const day = prev.days[dayIdx];
      const current = day.exercises[exIdx];
      if (!current) return prev;

      const otherNames = day.exercises.filter((_, i) => i !== exIdx).map(e => e.name);
      const replacement = swapExercise(current, equipment, otherNames);
      if (!replacement) return prev; // no candidates available — leave unchanged

      const newExercises = day.exercises.map((e, i) => i === exIdx ? replacement : e);
      const newDay = { ...day, exercises: newExercises };
      const newDays = prev.days.map((d, i) => i === dayIdx ? newDay : d);
      const updated = { ...prev, days: newDays };

      // Persist to localStorage so the Post page sees the swap when
      // importing this day later.
      try {
        localStorage.setItem("fit_ai_plan", JSON.stringify({
          plan: updated,
          generatedAt: Date.now(),
        }));
      } catch { /* ignore */ }

      return updated;
    });
  }, [equipment]);

  // BMI readout (rough guide only — see note in the UI). US units in, metric math.
  const _totalIn = (parseInt(heightFt) || 0) * 12 + (parseInt(heightIn) || 0);
  const _lb = parseFloat(weightLb) || 0;
  const bmi = _totalIn > 0 && _lb > 0 ? (703 * _lb) / (_totalIn * _totalIn) : null;
  const bmiCat = bmi === null ? "" : bmi < 18.5 ? "Underweight" : bmi < 25 ? "Normal" : bmi < 30 ? "Overweight" : "Obese";
  const inputStyle: CSSProperties = {
    width: "100%", padding: "11px 12px", borderRadius: 12, boxSizing: "border-box",
    background: "#161616", border: `1.5px solid ${C.border}`, color: C.text,
    fontSize: 15, fontWeight: 700, outline: "none",
  };

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, fontFamily: "system-ui, -apple-system, sans-serif" }}>
      {/* Header */}
      <div style={{ padding: "24px 20px 0", maxWidth: 700, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 4 }}>
          <div style={{
            width: 44, height: 44, borderRadius: 14, background: C.purpleBg,
            border: `2px solid ${C.purple}`, display: "flex", alignItems: "center",
            justifyContent: "center", fontSize: 22,
          }}>🤖</div>
          <div>
            <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900, color: C.text }}>AI Workout Planner</h1>
            <p style={{ margin: 0, fontSize: 12, color: C.sub }}>Personalized weekly plan — 100% free, instant</p>
          </div>
        </div>
      </div>

      {/* Config Form */}
      <div style={{ padding: "20px", maxWidth: 700, margin: "0 auto" }}>

        {/* Goal */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Your Goal</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 8 }}>
            {GOALS.map(g => (
              <button key={g.value} onClick={() => { setGoal(g.value); if (secondaryGoal === g.value) setSecondaryGoal(null); }} style={{
                padding: "12px 10px", borderRadius: 12, cursor: "pointer", textAlign: "left",
                background: goal === g.value ? C.purpleBg : "#161616",
                border: `1.5px solid ${goal === g.value ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>
                <div style={{ fontSize: 20, marginBottom: 4 }}>{g.emoji}</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{g.label}</div>
                <div style={{ fontSize: 10, color: C.sub, marginTop: 2 }}>{g.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* Secondary goal */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>Secondary Goal <span style={{ textTransform: "none", fontWeight: 600, opacity: 0.7 }}>· optional</span></div>
          <div style={{ fontSize: 11, color: C.sub, marginBottom: 10, opacity: 0.9 }}>Blended into your main goal — e.g. build muscle while getting stronger.</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {GOALS.filter(g => g.value !== goal).map(g => {
              const on = secondaryGoal === g.value;
              return (
                <button key={g.value} onClick={() => setSecondaryGoal(on ? null : g.value)} style={{
                  padding: "8px 14px", borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: "pointer",
                  background: on ? "#1E3D34" : "#161616", color: on ? "#A7DCC4" : C.sub,
                  border: `1px solid ${on ? C.purple : C.border}`, transition: "all 0.15s",
                }}>{g.emoji} {g.label}</button>
              );
            })}
          </div>
        </div>

        {/* Training for */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>Training For <span style={{ textTransform: "none", fontWeight: 600, opacity: 0.7 }}>· optional</span></div>
          <div style={{ fontSize: 11, color: C.sub, marginBottom: 10, opacity: 0.9 }}>Adds event-specific lifts, off-day sessions and finishers.</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 8 }}>
            {TRAINING_FOR.map(t => {
              const on = trainingFor === t.value;
              return (
                <button key={t.value} onClick={() => setTrainingFor(t.value)} style={{
                  padding: "10px 10px", borderRadius: 12, cursor: "pointer", textAlign: "left",
                  display: "flex", alignItems: "center", gap: 8,
                  background: on ? C.purpleBg : "#161616",
                  border: `1.5px solid ${on ? C.purple : C.border}`, transition: "all 0.15s",
                }}>
                  <span style={{ fontSize: 18 }}>{t.emoji}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: C.text }}>{t.label}</span>
                </button>
              );
            })}
          </div>
          {trainingFor !== "none" && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 11, color: C.sub, marginBottom: 6, fontWeight: 700 }}>When is it?</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {WEEKS_OUT.map(w => {
                  const on = weeksOut === w.value;
                  return (
                    <button key={w.label} onClick={() => setWeeksOut(w.value)} style={{
                      padding: "6px 12px", borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: "pointer",
                      background: on ? "#1E3D34" : "#161616", color: on ? "#A7DCC4" : C.sub,
                      border: `1px solid ${on ? C.purple : C.border}`, transition: "all 0.15s",
                    }}>{w.label}</button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Experience */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Experience Level</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(120px, 1fr))", gap: 8 }}>
            {EXPERIENCES.map(l => (
              <button key={l.value} onClick={() => setExperience(l.value)} style={{
                padding: "12px 8px", borderRadius: 12, cursor: "pointer", textAlign: "center",
                background: experience === l.value ? C.purpleBg : "#161616",
                border: `1.5px solid ${experience === l.value ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{l.label}</div>
                <div style={{ fontSize: 10, color: C.sub, marginTop: 2 }}>{l.desc}</div>
              </button>
            ))}
          </div>
          <button onClick={() => setReturning(r => !r)} style={{
            marginTop: 10, display: "flex", alignItems: "center", gap: 10, width: "100%",
            padding: "10px 12px", borderRadius: 12, cursor: "pointer", textAlign: "left",
            background: returning ? C.purpleBg : "#161616",
            border: `1.5px solid ${returning ? C.purple : C.border}`,
          }}>
            <span style={{ width: 20, height: 20, borderRadius: 6, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 900, color: "#fff", background: returning ? C.purple : "transparent", border: `1.5px solid ${returning ? C.purple : "#3A4A40"}` }}>{returning ? "✓" : ""}</span>
            <span>
              <span style={{ display: "block", fontSize: 13, fontWeight: 700, color: C.text }}>Coming back from a break</span>
              <span style={{ display: "block", fontSize: 11, color: C.sub }}>3+ weeks off — we'll ease the volume back in</span>
            </span>
          </button>
        </div>

        {autofilledFromStats && (
          <div style={{ display: "flex", alignItems: "center", gap: 7, background: "rgba(46,125,84,0.10)", border: "1px solid rgba(46,125,84,0.45)", borderRadius: 10, padding: "9px 12px", marginBottom: 16, fontSize: 12, color: "#4A9D6E" }}>
            <span style={{ fontWeight: 800 }}>✓</span>
            <span>Filled from your saved body metrics — edit below, or update them on <Link href="/stats" style={{ color: "#4A9D6E", fontWeight: 800, textDecoration: "underline" }}>Stats → Body</Link>.</span>
          </div>
        )}
        {/* Sex */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Sex <span style={{ textTransform: "none", fontWeight: 600, opacity: 0.7 }}>· optional</span></div>
          <div style={{ display: "flex", gap: 8 }}>
            {SEX_OPTIONS.map(s => (
              <button key={s.value} onClick={() => setSex(prev => prev === s.value ? "" : s.value)} style={{
                flex: 1, padding: "12px 8px", borderRadius: 12, cursor: "pointer", textAlign: "center",
                background: sex === s.value ? C.purpleBg : "#161616",
                border: `1.5px solid ${sex === s.value ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{s.label}</div>
              </button>
            ))}
          </div>
        </div>

        {/* About You — age + body (drives recovery + BMI guidance) */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>About You <span style={{ textTransform: "none", fontWeight: 600, opacity: 0.7 }}>· optional, sharpens the plan</span></div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 90px" }}>
              <div style={{ fontSize: 11, color: C.sub, marginBottom: 5 }}>Age</div>
              <input type="number" inputMode="numeric" value={age} onChange={e => setAge(e.target.value)} placeholder="—" style={inputStyle} />
            </div>
            <div style={{ flex: "1 1 70px" }}>
              <div style={{ fontSize: 11, color: C.sub, marginBottom: 5 }}>Height (ft)</div>
              <input type="number" inputMode="numeric" value={heightFt} onChange={e => setHeightFt(e.target.value)} placeholder="—" style={inputStyle} />
            </div>
            <div style={{ flex: "1 1 70px" }}>
              <div style={{ fontSize: 11, color: C.sub, marginBottom: 5 }}>Height (in)</div>
              <input type="number" inputMode="numeric" value={heightIn} onChange={e => setHeightIn(e.target.value)} placeholder="—" style={inputStyle} />
            </div>
            <div style={{ flex: "1 1 90px" }}>
              <div style={{ fontSize: 11, color: C.sub, marginBottom: 5 }}>Weight (lb)</div>
              <input type="number" inputMode="numeric" value={weightLb} onChange={e => setWeightLb(e.target.value)} placeholder="—" style={inputStyle} />
            </div>
          </div>
          {bmi !== null && (
            <div style={{ marginTop: 10, fontSize: 12, lineHeight: 1.5 }}>
              <span style={{ color: "#4A9D6E", fontWeight: 800 }}>BMI {bmi.toFixed(1)}</span>
              <span style={{ fontWeight: 700, color: C.text }}> · {bmiCat}</span>
              <span style={{ color: C.sub }}> — a rough guide only; your goal and experience drive the plan far more than this number.</span>
            </div>
          )}
        </div>

        {/* Days per week */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Days Per Week</div>
          <div style={{ display: "flex", gap: 8 }}>
            {DAYS_OPTIONS.map(d => (
              <button key={d.value} onClick={() => setDays(d.value)} style={{
                flex: 1, padding: "12px 8px", borderRadius: 12, cursor: "pointer", textAlign: "center",
                background: days === d.value ? C.purpleBg : "#161616",
                border: `1.5px solid ${days === d.value ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: C.text }}>{d.value}</div>
                <div style={{ fontSize: 10, color: C.sub }}>days</div>
              </button>
            ))}
          </div>
        </div>

        {/* Time per session — drives how many exercises per day */}
        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Time Per Session <span style={{ textTransform: "none", fontWeight: 600, opacity: 0.7 }}>· optional</span></div>
          <div style={{ display: "flex", gap: 8 }}>
            {MINUTES_OPTIONS.map(m => (
              <button key={m.value} onClick={() => setMinutes(prev => prev === m.value ? null : m.value)} style={{
                flex: 1, padding: "12px 6px", borderRadius: 12, cursor: "pointer", textAlign: "center",
                background: minutes === m.value ? C.purpleBg : "#161616",
                border: `1.5px solid ${minutes === m.value ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: C.text }}>{m.value}</div>
                <div style={{ fontSize: 10, color: C.sub }}>min</div>
              </button>
            ))}
          </div>
        </div>

        {/* Equipment */}
        <div style={{ marginBottom: 28 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Equipment Available</div>
          {/* Preset groups */}
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
            {EQUIPMENT_GROUPS.map(g => (
              <button key={g.label} onClick={() => handleEquipGroup(g.label, g.items)} style={{
                padding: "6px 12px", borderRadius: 999, fontSize: 11, fontWeight: 700, cursor: "pointer",
                background: activeEquipGroup === g.label ? C.purple : "#161D19",
                color: activeEquipGroup === g.label ? "#fff" : C.sub,
                border: `1px solid ${activeEquipGroup === g.label ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>{g.label}</button>
            ))}
          </div>
          {/* Individual toggles */}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {EQUIPMENT_TYPES.map(eq => (
              <button key={eq} onClick={() => toggleEquipment(eq)} style={{
                padding: "5px 10px", borderRadius: 8, fontSize: 11, fontWeight: 600, cursor: "pointer",
                background: equipment.includes(eq) ? "#1E3D34" : "#161616",
                color: equipment.includes(eq) ? "#A7DCC4" : C.sub,
                border: `1px solid ${equipment.includes(eq) ? C.purple : C.border}`,
                transition: "all 0.15s",
              }}>{eq}</button>
            ))}
          </div>
        </div>

        {/* Injuries / areas to protect — swaps out exercises that load them */}
        <div style={{ marginBottom: 28 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 4 }}>Injuries / Areas to Protect <span style={{ textTransform: "none", fontWeight: 600, opacity: 0.7 }}>· optional</span></div>
          <div style={{ fontSize: 11, color: C.sub, marginBottom: 10, opacity: 0.9 }}>We'll swap out exercises that stress these areas.</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
            {INJURY_OPTIONS.map(inj => {
              const on = injuries.includes(inj.value);
              return (
                <button key={inj.value} onClick={() => setInjuries(prev => on ? prev.filter(x => x !== inj.value) : [...prev, inj.value])} style={{
                  padding: "6px 12px", borderRadius: 999, fontSize: 12, fontWeight: 700, cursor: "pointer",
                  background: on ? "#1E3D34" : "#161616",
                  color: on ? "#A7DCC4" : C.sub,
                  border: `1px solid ${on ? C.purple : C.border}`,
                  transition: "all 0.15s",
                }}>{on ? "✓ " : ""}{inj.label}</button>
              );
            })}
          </div>
        </div>

        {/* Generate Button */}
        <button onClick={generate} disabled={generating} style={{
          width: "100%", padding: "16px", borderRadius: 14, cursor: generating ? "not-allowed" : "pointer",
          background: generating ? C.purpleMid : `linear-gradient(135deg, ${C.purple}, #4A9D6E)`,
          border: "none", color: "#fff", fontSize: 16, fontWeight: 900, letterSpacing: "0.01em",
          boxShadow: generating ? "none" : `0 4px 24px ${C.purple}44`,
          transition: "all 0.2s",
        }}>
          {generating ? "⚡ Generating your plan..." : "🤖 Generate My Plan"}
        </button>
      </div>

      {/* Plan Output */}
      {plan && (
        <div style={{ padding: "0 20px 80px", maxWidth: 700, margin: "0 auto" }}>
          {/* Plan Header */}
          <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 16, padding: "20px", marginBottom: 20 }}>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
              <div>
                <div style={{ fontSize: 20, fontWeight: 900, color: C.text }}>{plan.splitName}</div>
                <div style={{ fontSize: 13, color: C.sub, marginTop: 4 }}>
                  {GOALS.find(g => g.value === plan.goal)?.emoji}{" "}
                  {GOALS.find(g => g.value === plan.goal)?.label}
                  {plan.secondaryGoal ? ` + ${GOALS.find(g => g.value === plan.secondaryGoal)?.label}` : ""} ·{" "}
                  {plan.experience ? EXPERIENCES.find(e => e.value === plan.experience)?.label : plan.level.charAt(0).toUpperCase() + plan.level.slice(1)}
                </div>
                {plan.trainingFor && (
                  <div style={{ fontSize: 12, color: "#4A9D6E", fontWeight: 700, marginTop: 4 }}>
                    {TRAINING_FOR.find(t => t.value === plan.trainingFor)?.emoji} Training for {TRAINING_FOR.find(t => t.value === plan.trainingFor)?.label}
                    {plan.phase ? <span style={{ color: C.gold }}> · {plan.phase}</span> : null}
                  </div>
                )}
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontSize: 22, fontWeight: 900, color: "#4A9D6E" }}>{plan.weeklyVolume}</div>
                <div style={{ fontSize: 11, color: C.sub }}>weekly total</div>
              </div>
            </div>

            {/* Week grid */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginTop: 16 }}>
              {DAY_NAMES.map((name, i) => {
                const dayNum = i + 1;
                const isRest = plan.restDays.includes(dayNum);
                const trainingDay = plan.days.find(d => d.dayNum === dayNum);
                const extra = plan.extraSessions?.find(x => x.dayNum === dayNum);
                return (
                  <div key={name} style={{
                    textAlign: "center", padding: "8px 4px", borderRadius: 8,
                    background: isRest ? "#161616" : C.purpleBg,
                    border: `1px solid ${isRest ? C.border : C.purple}`,
                  }}>
                    <div style={{ fontSize: 9, fontWeight: 700, color: C.sub, textTransform: "uppercase" }}>{name}</div>
                    <div style={{ fontSize: 10, color: isRest ? C.sub : "#4A9D6E", fontWeight: 700, marginTop: 2 }}>
                      {isRest ? (extra ? <span style={{ color: C.gold }}>{extra.emoji}</span> : "REST") : trainingDay?.label.split(" ")[0] ?? ""}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Training Days */}
          <div style={{ marginBottom: 12, fontSize: 12, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: "0.08em" }}>
            Your Weekly Schedule
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginBottom: 24 }}>
            {Array.from({ length: 7 }, (_, i) => {
              const dayNum = i + 1;
              const isRest = plan.restDays.includes(dayNum);
              const trainingDay = plan.days.find(d => d.dayNum === dayNum);
              return (
                <div key={dayNum} style={{ display: "grid", gridTemplateColumns: "40px 1fr", gap: 10, alignItems: "start" }}>
                  <div style={{ paddingTop: 14, textAlign: "center" }}>
                    <div style={{ fontSize: 10, fontWeight: 700, color: C.sub, textTransform: "uppercase" }}>{DAY_NAMES[i]}</div>
                  </div>
                  <DayCard
                    day={trainingDay}
                    isRest={isRest}
                    dayNum={dayNum}
                    extra={plan.extraSessions?.find(x => x.dayNum === dayNum)}
                    onRecycleExercise={trainingDay ? (exIdx) => handleRecycleExercise(dayNum, exIdx) : undefined}
                  />
                </div>
              );
            })}
          </div>

          {/* Tips */}
          <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 16, padding: "16px 20px" }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: "#4A9D6E", marginBottom: 12 }}>💡 Pro Tips for {GOALS.find(g => g.value === plan.goal)?.label}</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {plan.tips.map((tip, i) => (
                <div key={i} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                  <span style={{ color: C.gold, flexShrink: 0 }}>→</span>
                  <span style={{ fontSize: 12, color: C.sub, lineHeight: 1.5 }}>{tip}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Regenerate */}
          <button onClick={generate} disabled={generating} style={{
            width: "100%", marginTop: 16, padding: "13px", borderRadius: 12,
            cursor: generating ? "not-allowed" : "pointer",
            background: generating
              ? "rgba(46,125,84,0.15)"
              : `linear-gradient(135deg,${C.purple},#4A9D6E)`,
            border: `1px solid ${generating ? C.purple : "transparent"}`,
            color: "#fff", fontSize: 14, fontWeight: 800,
            opacity: generating ? 0.7 : 1,
            transition: "all 0.2s",
          }}>
            {generating ? "⚡ Generating new plan..." : "🔄 Regenerate Plan"}
          </button>
        </div>
      )}
    </div>
  );
}
