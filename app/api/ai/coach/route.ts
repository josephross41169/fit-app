// app/api/ai/coach/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// AI Coach (FIT-88). One POST endpoint, `action` picks what to do:
//   get          → the user's active plan + their saved intake
//   summary      → read the intake (+ photos) and write the confirmation
//                  summary: approach, what it won't recommend, foods, daily
//                  macro + micro targets, and the weekly split (kept hidden)
//   day          → build ONE day (workout with sets/reps/weights + meals with
//                  recipes). The page asks for all 7 days in parallel so no
//                  single request runs long.
//   save         → store the confirmed week as the active plan
//   update_day   → save edits to one day (e.g. after a coach chat)
//   chat         → talk about today's workout; returns a reply and the
//                  updated exercise list (skip / swap / add / adjust)
//   assess       → weekly check-in. The plan is built ONCE for the length the
//                  user picked (same weekly program every week). At the start of
//                  each new week this looks at what they actually logged and
//                  only adjusts: weights/reps, swaps for skipped or painful
//                  exercises, meals they never log, calorie/macro targets.
//                  Writes a short "What changed this week" note.
//
// Server-side only (Anthropic key in env). Every call checks the caller's
// session, logs its cost to ai_usage_log, and has a daily cap.
// ─────────────────────────────────────────────────────────────────────────────
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { DOW, addDays, weeksUntil, weekOfPlan, type CoachIntake, type CoachSummary, type PlanDay, type PlanChange } from "@/lib/aiCoach";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || "";
const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || "", process.env.SUPABASE_SERVICE_ROLE_KEY || "");
const MODEL = "claude-sonnet-5-5";

// Daily caps per user (calls, not tokens).
const CAPS: Record<string, number> = { coach_summary: 12, coach_day: 60, coach_chat: 80, coach_assess: 6 };

const SAFETY = `You are Livelee's AI fitness and nutrition coach. Give general fitness and nutrition guidance only, never medical advice or diagnoses. Respect every injury and limitation: never program movements that load an injured area in a risky way; pick safer variations. Never go below safe intake (about 1,500 kcal for men, 1,200 kcal for women, or a 25% deficit, whichever is higher), and never push weight loss on someone who seems underweight or mentions disordered eating. Respect allergies and foods they won't eat with zero exceptions.`;

async function claude(opts: { system: string; content: any[]; maxTokens: number }) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: opts.maxTokens,
      output_config: { effort: "low" },
      system: opts.system,
      messages: [{ role: "user", content: opts.content }],
    }),
  });
  if (!r.ok) throw new Error(`AI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const text = (j.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
  return { text, usage: j.usage || {} };
}

function parseJson(text: string): any {
  const cleaned = text.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  try { return JSON.parse(cleaned); } catch {}
  const a = cleaned.indexOf("{"), b = cleaned.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(cleaned.slice(a, b + 1)); } catch {} }
  return null;
}

// Sonnet 5.5: $2 in / $10 out per million tokens → cents.
const costCents = (u: any) => Math.ceil(((u.input_tokens || 0) * 200 + (u.output_tokens || 0) * 1000) / 1_000_000);

async function logUsage(userId: string, feature: string, usage: any) {
  try {
    await admin.from("ai_usage_log").insert({ user_id: userId, feature, cost_cents: costCents(usage), input_tokens: usage.input_tokens || 0, output_tokens: usage.output_tokens || 0 });
  } catch {}
}
async function overCap(userId: string, feature: string) {
  const since = new Date(Date.now() - 86400000).toISOString();
  const { count } = await admin.from("ai_usage_log").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("feature", feature).gte("created_at", since);
  return (count || 0) >= (CAPS[feature] || 50);
}

function intakeText(i: CoachIntake) {
  const ht = i.heightIn ? `${Math.floor(i.heightIn / 12)}'${Math.round(i.heightIn % 12)}"` : "not given";
  return [
    `Main goal: ${i.goal}${i.trainingFor ? ` · training for: ${i.trainingFor}` : ""}${i.eventDate ? ` on ${i.eventDate}` : ""}`,
    `Height ${ht}, weight ${i.weightLb ? i.weightLb + " lb" : "not given"}, age ${i.age || "not given"}, sex ${i.sex === "unspecified" ? "prefer not to say" : i.sex}`,
    `Experience: ${i.experience}. Trains ${i.days} days a week, ${i.minutes} min per session.`,
    `Has access to: ${(i.access || []).join(", ") || "not given"}`,
    `Injuries / limitations: ${(i.injuries || []).filter((x) => x !== "None").join(", ") || "none"}${i.injuryNotes ? ` — details: ${i.injuryNotes}` : ""}`,
    `Cuisines they like: ${(i.cuisines || []).join(", ") || "any"}`,
    `Proteins they like: ${(i.proteins || []).join(", ") || "any"}`,
    `Carbs / extras they like: ${(i.carbs || []).join(", ") || "any"}`,
    `Diet style: ${i.diet || "No restrictions"}. Allergies: ${i.allergies || "none"}. Won't eat: ${i.dislikes || "nothing listed"}.`,
    `Eats ${i.mealsPerDay} meals + ${i.snacks} snack(s) a day. Cooking: ${i.cooking}. Grocery budget: ${i.budget}. Eats out: ${i.eatingOut}. Supplements: ${i.supplements || "none"}.`,
    `Nutrition focus: ${(i.focusNutrients || []).join(", ") || "none"}`,
    i.notes ? `In their own words: """${String(i.notes).slice(0, 2000)}"""` : "",
  ].filter(Boolean).join("\n");
}

function photoBlocks(i: CoachIntake) {
  return (i.photos || []).filter((p) => /^https:\/\//.test(p.url)).slice(0, 6).flatMap((p) => [
    { type: "text", text: `Photo (${p.kind}):` },
    { type: "image", source: { type: "url", url: p.url } },
  ]);
}

// What they've actually lifted lately, so the plan suggests real weights.
async function liftHistory(userId: string) {
  const since = new Date(Date.now() - 90 * 86400000).toISOString();
  const { data } = await admin.from("activity_logs").select("exercises, logged_at").eq("user_id", userId).eq("log_type", "workout")
    .gte("logged_at", since).order("logged_at", { ascending: false }).limit(60);
  const best = new Map<string, string>();
  (data || []).forEach((l: any) => (Array.isArray(l.exercises) ? l.exercises : []).forEach((e: any) => {
    const name = String(e?.name || "").trim();
    if (!name || best.has(name.toLowerCase())) return;
    const ws: string[] = Array.isArray(e.weights) ? e.weights.filter(Boolean) : e.weight ? [e.weight] : [];
    const top = ws.map((w) => parseFloat(w)).filter((n) => n > 0).sort((a, b) => b - a)[0];
    best.set(name.toLowerCase(), `${name}: ${top ? top + " lb" : "bodyweight"} × ${e.reps || "?"} reps (${String(l.logged_at).slice(0, 10)})`);
  }));
  return Array.from(best.values()).slice(0, 40);
}

// Last week vs. plan — feeds the next week's adjustments.
async function lastWeekReport(userId: string) {
  const { data: prev } = await admin.from("ai_plans").select("days, start_date").eq("user_id", userId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!prev?.days) return "";
  const start = prev.start_date as string;
  const end = addDays(start, 7);
  const { data: logs } = await admin.from("activity_logs").select("log_type, logged_at, calories_total, protein_g").eq("user_id", userId)
    .gte("logged_at", start + "T00:00:00Z").lt("logged_at", end + "T23:59:59Z");
  const planned = (prev.days as PlanDay[]).filter((d) => d.type !== "rest").length;
  const workouts = new Set((logs || []).filter((l: any) => l.log_type === "workout").map((l: any) => String(l.logged_at).slice(0, 10))).size;
  const nut = (logs || []).filter((l: any) => l.log_type === "nutrition");
  const days = new Set(nut.map((l: any) => String(l.logged_at).slice(0, 10))).size || 1;
  const kcal = Math.round(nut.reduce((s: number, l: any) => s + (l.calories_total || 0), 0) / days);
  const prot = Math.round(nut.reduce((s: number, l: any) => s + (l.protein_g || 0), 0) / days);
  return `Last week: ${workouts} of ${planned} planned training days logged. Nutrition logged on ${nut.length ? days : 0} days, averaging ${kcal || "?"} kcal and ${prot || "?"} g protein on logged days. Adjust this week to fit what they actually do.`;
}

export async function POST(req: NextRequest) {
  try {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    const { data: ud, error: ue } = await admin.auth.getUser(token);
    if (ue || !ud?.user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
    const uid = ud.user.id;
    const body = await req.json().catch(() => ({}));
    const action = String(body.action || "");

    // ── get ───────────────────────────────────────────────────────────────
    if (action === "get") {
      const [{ data: plan }, { data: profile }] = await Promise.all([
        admin.from("ai_plans").select("*").eq("user_id", uid).eq("status", "active").order("created_at", { ascending: false }).limit(1).maybeSingle(),
        admin.from("ai_coach_profiles").select("intake").eq("user_id", uid).maybeSingle(),
      ]);
      let due = false, complete = false, week = 1;
      if (plan?.start_date && /^\d{4}-\d{2}-\d{2}$/.test(String(body.today || ""))) {
        week = weekOfPlan(plan.start_date, body.today);
        const total = Number(plan.weeks) || 1;
        complete = week > total;
        due = !complete && week > (Number(plan.week_num) || 1);
      }
      return NextResponse.json({ plan: plan || null, intake: profile?.intake || null, due, complete, week });
    }

    if (!ANTHROPIC_KEY) return NextResponse.json({ error: "The AI coach isn't set up yet." }, { status: 500 });

    // ── summary ───────────────────────────────────────────────────────────
    if (action === "summary") {
      const intake = body.intake as CoachIntake;
      if (!intake?.goal) return NextResponse.json({ error: "Pick a goal first." }, { status: 400 });
      if (await overCap(uid, "coach_summary")) return NextResponse.json({ error: "You've rebuilt a lot today. Try again tomorrow." }, { status: 429 });
      await admin.from("ai_coach_profiles").upsert({ user_id: uid, intake, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
      const today = new Date().toISOString().slice(0, 10);
      const planWeeks = Math.max(1, Math.min(52, Number(intake.planWeeks) || weeksUntil(intake.eventDate) || 12));
      const system = `${SAFETY}

Read the person's intake (and any photos: goal physiques, current progress, foods they love or want to make) and write a CONFIRMATION SUMMARY of how you'll coach them. Do not list specific workouts or meals yet. Reply with JSON only, exactly this shape:
{"headline": string (one sentence, e.g. "Build muscle for June 14 with extra shoulder and arm volume"),
 "weeks": ${planWeeks} (the plan length they chose; today is ${today}),
 "training": [3-5 short bullets: goal and emphasis, days × minutes and what cardio, equipment it will use, how weights progress],
 "avoid": [{"name": exercise or movement it will NOT program, "why": short reason}] (base on injuries/limitations/experience/equipment; can be empty),
 "avoidNote": one sentence naming the safer swaps it will use instead,
 "foods": [3-5 bullets: cuisines and proteins it will build meals around, cooking/prep style, budget, eating-out strategy],
 "never": [every allergy and food they won't eat],
 "targets": {"calories": n, "protein": g, "carbs": g, "fat": g} (daily; estimate from body stats, goal and activity — Mifflin-St Jeor style),
 "micros": [4-7 items {"name": e.g. "Fiber", "target": e.g. "35 g", "why": short}] (include their focus nutrients, plus water),
 "split": [7 items, Monday first, {"day": 0-6, "type": "lift"|"cardio"|"rest", "title": e.g. "Push", "minutes": n}] (exactly ${intake.days} lift days unless their goal is endurance, then mix in cardio days),
 "photoNotes": one sentence on what you took from their photos and notes, or "" if none,
 "phases": [2-5 items covering weeks 1-${planWeeks} in order, {"name": short e.g. "Build volume", "weeks": e.g. "1-4", "focus": one short sentence}] (include a lighter recovery week every 4-6 weeks if the plan is 6+ weeks, and a peak/taper at the end if they have an event)}`;
      const { text, usage } = await claude({ system, maxTokens: 6000, content: [...photoBlocks(intake), { type: "text", text: intakeText(intake) }] });
      await logUsage(uid, "coach_summary", usage);
      const summary = parseJson(text) as CoachSummary | null;
      if (!summary?.targets || !Array.isArray(summary.split)) return NextResponse.json({ error: "The coach got confused. Try again." }, { status: 502 });
      summary.weeks = planWeeks;
      return NextResponse.json({ summary });
    }

    // ── day ───────────────────────────────────────────────────────────────
    if (action === "day") {
      const intake = body.intake as CoachIntake;
      const summary = body.summary as CoachSummary;
      const date = String(body.date || "");
      const idx = Math.max(0, Math.min(6, Number(body.index) || 0));
      const part: "workout" | "meals" = body.part === "meals" ? "meals" : "workout";
      if (!intake || !summary || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "Missing plan details." }, { status: 400 });
      if (await overCap(uid, "coach_day")) return NextResponse.json({ error: "Daily limit reached. Try again tomorrow." }, { status: 429 });
      const dow = (new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7;
      const slot = summary.split.find((s) => s.day === dow) || { type: "rest", title: "Rest", minutes: 0 };
      const history = part === "workout" && slot.type === "lift" ? await liftHistory(uid) : [];
      const report = part === "workout" && idx === 0 ? await lastWeekReport(uid) : "";
      const others = summary.split.map((s) => `${DOW[s.day]}: ${s.type} ${s.title}`).join(", ");
      const system = `${SAFETY}

You are building ONE day of this person's weekly plan. Approved approach:
${summary.headline}
Training: ${summary.training.join(" | ")}
Never program: ${summary.avoid.map((a) => a.name).join(", ") || "n/a"} (${summary.avoidNote || ""})
Foods: ${summary.foods.join(" | ")}
Never use these foods: ${summary.never.join(", ") || "none"}
Daily targets: ${summary.targets.calories} kcal, ${summary.targets.protein} g protein, ${summary.targets.carbs} g carbs, ${summary.targets.fat} g fat. Micros: ${summary.micros.map((m) => `${m.name} ${m.target}`).join(", ")}.
Week split: ${others}.

Today is ${DOW[dow]} ${date}: ${slot.type} — ${slot.title}${slot.minutes ? `, ${slot.minutes} min` : ""}.
${part === "meals" ? "" : history.length ? `Their recent lifts (use these to pick working weights; progress slightly when they hit their reps):\n${history.join("\n")}` : "No lift history yet — suggest conservative starting weights for their experience and body weight."}
${report}

${part === "workout" ? `Build ONLY today's training. Reply with JSON only:
{"type": "${slot.type}", "title": string, "focus": string (muscles or purpose), "minutes": n, "warmup": short string,
 "exercises": [{"name": string, "sets": n, "reps": string like "8" or "8-10", "weight": string like "70 lb" or "bodyweight", "rest": string like "90 s", "notes": short cue}] (empty for rest days; 4-7 for lift days),
 "cardio": [{"type": string, "minutes": n, "notes": string}] (optional; light walk/mobility ideas on rest days are fine),
 "tip": one short coaching tip for the day}`
: `Build ONLY today's meals. Reply with JSON only:
{"meals": [${intake.mealsPerDay} meals + ${intake.snacks} snack(s), each {"slot": "Breakfast"|"Lunch"|"Dinner"|"Snack", "name": string, "kcal": n, "protein": g, "carbs": g, "fat": g, "fiber": g, "prep_min": n, "ingredients": [amounts + items], "steps": [3-6 short steps]}]}
Meals must add up close to the daily targets (${slot.type === "rest" ? "slightly fewer carbs on this rest day" : "this is a training day, so carbs around the workout"}), use the foods they like, fit their cooking style and budget, and vary from other days of the week (it's day ${idx + 1} of 7: if they meal prep, reuse the prepped lunch Mon–Thu).`}`;
      const { text, usage } = await claude({ system, maxTokens: part === "meals" ? 7000 : 4000, content: [{ type: "text", text: intakeText(intake) }] });
      await logUsage(uid, "coach_day", usage);
      const day = parseJson(text);
      if (!day || (part === "meals" && !Array.isArray(day.meals))) return NextResponse.json({ error: "The coach got confused. Try again." }, { status: 502 });
      const clean: PlanDay = {
        date, type: (["lift", "cardio", "rest"].includes(day.type) ? day.type : slot.type) as PlanDay["type"],
        title: String(day.title || slot.title || "Day"), focus: day.focus || "", minutes: Number(day.minutes) || slot.minutes || 0,
        warmup: day.warmup || "", tip: day.tip || "",
        exercises: (Array.isArray(day.exercises) ? day.exercises : []).slice(0, 10).map((e: any) => ({
          name: String(e.name || "Exercise"), sets: Math.max(1, Math.min(10, Number(e.sets) || 3)), reps: String(e.reps || "10"),
          weight: e.weight ? String(e.weight) : "", rest: e.rest ? String(e.rest) : "", notes: e.notes ? String(e.notes) : "",
        })),
        cardio: Array.isArray(day.cardio) ? day.cardio.slice(0, 3) : [],
        meals: (Array.isArray(day.meals) ? day.meals : []).slice(0, 8).map((m: any) => ({
          slot: String(m.slot || "Meal"), name: String(m.name || "Meal"), kcal: Math.round(Number(m.kcal) || 0),
          protein: Math.round(Number(m.protein) || 0), carbs: Math.round(Number(m.carbs) || 0), fat: Math.round(Number(m.fat) || 0),
          fiber: Math.round(Number(m.fiber) || 0), prep_min: Math.round(Number(m.prep_min) || 0),
          ingredients: Array.isArray(m.ingredients) ? m.ingredients.map(String).slice(0, 20) : [],
          steps: Array.isArray(m.steps) ? m.steps.map(String).slice(0, 10) : [],
        })),
      };
      return NextResponse.json({ day: clean, part });
    }

    // ── save ──────────────────────────────────────────────────────────────
    if (action === "save") {
      const days = body.days as PlanDay[];
      if (!Array.isArray(days) || days.length !== 7) return NextResponse.json({ error: "The plan is incomplete." }, { status: 400 });
      await admin.from("ai_plans").update({ status: "archived" }).eq("user_id", uid).eq("status", "active");
      const sum = (body.summary || {}) as CoachSummary;
      const { data, error } = await admin.from("ai_plans").insert({
        user_id: uid, status: "active", start_date: days[0].date, summary: sum, intake: body.intake || null, days,
        program: days, weeks: Math.max(1, Math.min(52, Number(sum.weeks) || 12)), week_num: 1, phases: sum.phases || [], changes: [],
      }).select("*").single();
      if (error) return NextResponse.json({ error: error.message }, { status: 500 });
      return NextResponse.json({ plan: data });
    }

    // ── update_day ────────────────────────────────────────────────────────
    if (action === "update_day") {
      const { data: plan } = await admin.from("ai_plans").select("id, days").eq("id", String(body.planId || "")).eq("user_id", uid).maybeSingle();
      if (!plan) return NextResponse.json({ error: "Plan not found." }, { status: 404 });
      const days = (plan.days || []) as PlanDay[];
      const i = days.findIndex((d) => d.date === body.date);
      if (i < 0) return NextResponse.json({ error: "Day not found." }, { status: 404 });
      if (Array.isArray(body.exercises)) days[i] = { ...days[i], exercises: body.exercises.slice(0, 15) };
      if (Array.isArray(body.meals)) days[i] = { ...days[i], meals: body.meals.slice(0, 10) };
      await admin.from("ai_plans").update({ days }).eq("id", plan.id);
      return NextResponse.json({ ok: true, day: days[i] });
    }

    // ── assess (weekly check-in) ──────────────────────────────────────────
    if (action === "assess") {
      const today = String(body.today || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return NextResponse.json({ error: "Missing date." }, { status: 400 });
      const { data: plan } = await admin.from("ai_plans").select("*").eq("user_id", uid).eq("status", "active").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!plan?.start_date) return NextResponse.json({ error: "No active plan." }, { status: 404 });
      const total = Number(plan.weeks) || 1;
      const week = weekOfPlan(plan.start_date, today);
      const from = Number(plan.week_num) || 1;
      if (week <= from) return NextResponse.json({ plan, already: true });
      if (week > total) {
        await admin.from("ai_plans").update({ status: "completed" }).eq("id", plan.id);
        return NextResponse.json({ plan: null, complete: true });
      }
      // Claim this week first so two open tabs don't both run it.
      const { data: claimed } = await admin.from("ai_plans").update({ week_num: week }).eq("id", plan.id).eq("week_num", from).select("id");
      if (!claimed?.length) {
        const { data: fresh } = await admin.from("ai_plans").select("*").eq("id", plan.id).maybeSingle();
        return NextResponse.json({ plan: fresh, already: true });
      }
      const program = (plan.program || plan.days || []) as PlanDay[];
      const s = (plan.summary || {}) as CoachSummary;
      const newStart = addDays(plan.start_date, (week - 1) * 7);
      const shift = (d: PlanDay, i: number): PlanDay => ({ ...d, date: addDays(newStart, i), exercises: (d.exercises || []).map((e) => ({ ...e, status: undefined })) });
      const fallback = async (note: string) => {
        const days = program.map(shift);
        const changes = [...((plan.changes || []) as PlanChange[]), { week, notes: [note], at: new Date().toISOString() }];
        const { data: upd } = await admin.from("ai_plans").update({ days, changes }).eq("id", plan.id).select("*").single();
        return NextResponse.json({ plan: upd });
      };
      if (await overCap(uid, "coach_assess")) return fallback("Same plan as last week.");

      // Last week: what was planned vs. what they logged.
      const lastStart = addDays(newStart, -7);
      const lastDays = (plan.days || []) as PlanDay[];
      const { data: logs } = await admin.from("activity_logs").select("log_type, logged_at, exercises, cardio, calories_total, protein_g, notes, workout_type")
        .eq("user_id", uid).gte("logged_at", lastStart + "T00:00:00Z").lt("logged_at", newStart + "T12:00:00Z").order("logged_at");
      const did = (logs || []).filter((l: any) => l.log_type === "workout").map((l: any) => {
        const ex = (Array.isArray(l.exercises) ? l.exercises : []).map((e: any) => {
          const ws = (Array.isArray(e.weights) ? e.weights : [e.weight]).filter(Boolean).join("/");
          const rs = (Array.isArray(e.repsArr) ? e.repsArr : [e.reps]).filter(Boolean).join("/");
          return `${e.name}: ${ws || "bw"} × ${rs}`;
        });
        const ca = (Array.isArray(l.cardio) ? l.cardio : []).map((c: any) => `${c.type} ${c.duration || ""}min ${c.distance || ""}`);
        return `${String(l.logged_at).slice(0, 10)}: ${[...ex, ...ca].join("; ") || l.workout_type || "workout"}`;
      });
      const nut = (logs || []).filter((l: any) => l.log_type === "nutrition");
      const nDays = new Set(nut.map((l: any) => String(l.logged_at).slice(0, 10))).size;
      const kcal = nDays ? Math.round(nut.reduce((a: number, l: any) => a + (l.calories_total || 0), 0) / nDays) : 0;
      const prot = nDays ? Math.round(nut.reduce((a: number, l: any) => a + (l.protein_g || 0), 0) / nDays) : 0;
      const ate = new Set(nut.map((l: any) => String(l.notes || "")).filter((n: string) => n.startsWith("AI plan: ")).map((n: string) => n.slice(9)));
      const { data: me } = await admin.from("users").select("body_weight_lbs").eq("id", uid).maybeSingle();
      const phase = (s.phases || []).find((p) => { const [a, b] = String(p.weeks).split("-").map((x) => parseInt(x)); return week >= a && week <= (b || a); });
      const plannedTxt = lastDays.map((d, i) => `Day ${i + 1} (${d.date}) ${d.type} ${d.title}: ${(d.exercises || []).map((e) => `${e.name} ${e.sets}x${e.reps}@${e.weight || "bw"}`).join(", ")}`).join("\n");
      const mealsTxt = program.map((d, i) => `Day ${i + 1}: ${(d.meals || []).map((m) => `${m.slot}=${m.name}${ate.has(m.name) ? " (logged)" : ""}`).join(", ")}`).join("\n");
      const system = `${SAFETY}
You're doing the weekly check-in on a ${total}-week plan: "${s.headline || ""}". This is the start of week ${week} of ${total}${phase ? ` — phase "${phase.name}": ${phase.focus}` : ""}.
The plan is NOT rebuilt. Keep the same weekly program and meals, and only adjust based on how last week went:
- Progress weights/reps on lifts they completed (small jumps), hold or reduce where they missed reps.
- Replace an exercise only if they skipped it repeatedly or it seems to cause problems; otherwise keep every exercise.
- If they missed whole sessions, keep the program but you may trim volume slightly so it's doable.
- Apply the current phase (e.g. a recovery week = fewer sets / lighter loads).
- Keep meals they logged; swap meals they never logged for similar ones they're likelier to eat (same targets, foods they like). Swaps need a full recipe.
- Nudge daily targets only if their logged intake/weight trend calls for it.
Never program: ${(s.avoid || []).map((a) => a.name).join(", ") || "n/a"}. Never use foods: ${(s.never || []).join(", ") || "none"}.
Reply with JSON only:
{"changes": [2-5 short plain-English bullets for the user, e.g. "Incline press up to 75 lb — you hit all your reps"],
 "workouts": [{"day": 1-7, "exercises": [{"name","sets","reps","weight","rest","notes"}]}] (ONLY days whose exercises changed; full list for that day),
 "meal_swaps": [{"day": 1-7, "slot": string, "meal": {"slot","name","kcal","protein","carbs","fat","fiber","prep_min","ingredients":[],"steps":[]}}],
 "targets": {"calories","protein","carbs","fat"} or null if unchanged}`;
      const user = `Current daily targets: ${JSON.stringify(s.targets || {})}
Body weight now: ${me?.body_weight_lbs || "unknown"} lb (at start: ${(plan.intake as any)?.weightLb || "unknown"} lb).
LAST WEEK PLANNED:
${plannedTxt}
LAST WEEK LOGGED WORKOUTS:
${did.join("\n") || "none logged"}
Nutrition: logged on ${nDays} of 7 days, averaging ${kcal || "?"} kcal and ${prot || "?"} g protein on those days.
MEALS IN THE PLAN (repeat weekly):
${mealsTxt}`;
      let out: any = null;
      try {
        const r = await claude({ system, maxTokens: 9000, content: [{ type: "text", text: user }] });
        await logUsage(uid, "coach_assess", r.usage);
        out = parseJson(r.text);
      } catch {}
      if (!out) return fallback("Same plan as last week. Your coach couldn't check in this time.");

      const prog = program.map((d) => ({ ...d, exercises: [...(d.exercises || [])], meals: [...(d.meals || [])] }));
      (Array.isArray(out.workouts) ? out.workouts : []).forEach((w: any) => {
        const i = Number(w.day) - 1;
        if (!prog[i] || !Array.isArray(w.exercises) || !w.exercises.length) return;
        prog[i].exercises = w.exercises.slice(0, 10).map((e: any) => ({
          name: String(e.name || "Exercise"), sets: Math.max(1, Math.min(10, Number(e.sets) || 3)), reps: String(e.reps || "10"),
          weight: e.weight ? String(e.weight) : "", rest: e.rest ? String(e.rest) : "", notes: e.notes ? String(e.notes) : "",
        }));
      });
      (Array.isArray(out.meal_swaps) ? out.meal_swaps : []).forEach((m: any) => {
        const i = Number(m.day) - 1; const meal = m.meal;
        if (!prog[i] || !meal?.name) return;
        const j = prog[i].meals.findIndex((x) => x.slot.toLowerCase() === String(m.slot || meal.slot || "").toLowerCase());
        const clean = {
          slot: String(meal.slot || m.slot || "Meal"), name: String(meal.name), kcal: Math.round(Number(meal.kcal) || 0), protein: Math.round(Number(meal.protein) || 0),
          carbs: Math.round(Number(meal.carbs) || 0), fat: Math.round(Number(meal.fat) || 0), fiber: Math.round(Number(meal.fiber) || 0), prep_min: Math.round(Number(meal.prep_min) || 0),
          ingredients: Array.isArray(meal.ingredients) ? meal.ingredients.map(String).slice(0, 20) : [], steps: Array.isArray(meal.steps) ? meal.steps.map(String).slice(0, 10) : [],
        };
        if (j >= 0) prog[i].meals[j] = clean;
      });
      const t = out.targets;
      const summary = t && Number(t.calories) > 0 ? { ...s, targets: { calories: Math.round(+t.calories), protein: Math.round(+t.protein), carbs: Math.round(+t.carbs), fat: Math.round(+t.fat) } } : s;
      const notes = (Array.isArray(out.changes) ? out.changes : []).map(String).slice(0, 6);
      const changes = [...((plan.changes || []) as PlanChange[]), { week, notes: notes.length ? notes : ["No changes needed. Keep it up."], at: new Date().toISOString() }];
      const { data: upd } = await admin.from("ai_plans").update({ program: prog, days: prog.map(shift), summary, changes }).eq("id", plan.id).select("*").single();
      return NextResponse.json({ plan: upd });
    }

    // ── chat (about a workout, before or during the session) ──────────────
    if (action === "chat") {
      if (await overCap(uid, "coach_chat")) return NextResponse.json({ error: "You've hit today's coach chat limit. It resets tomorrow." }, { status: 429 });
      const msg = String(body.message || "").slice(0, 1000).trim();
      if (!msg) return NextResponse.json({ error: "Type a message first." }, { status: 400 });
      const exercises = Array.isArray(body.exercises) ? body.exercises.slice(0, 15) : [];
      const history = (Array.isArray(body.history) ? body.history : []).slice(-8)
        .map((h: any) => `${h.role === "user" ? "Them" : "Coach"}: ${String(h.text || "").slice(0, 500)}`).join("\n");
      const { data: plan } = await admin.from("ai_plans").select("summary").eq("user_id", uid).eq("status", "active").limit(1).maybeSingle();
      const s = plan?.summary as CoachSummary | undefined;
      const system = `${SAFETY}
You're coaching someone through today's workout${body.title ? ` (${body.title})` : ""}, before or during the session.${s ? ` Their plan: ${s.headline}. Never program: ${s.avoid.map((a) => a.name).join(", ")}.` : ""}
They can ask questions, skip or swap exercises, say they did extra work, or say something hurts. If something hurts sharply, tell them to stop that movement and avoid loading it; suggest seeing a professional if pain persists.
When the workout should change, return the FULL updated exercise list: keep exercises they're keeping, set "status":"swapped" on replacements and "status":"added" on exercises they added or did extra, drop skipped ones, and rebalance the rest so total volume stays sensible. If nothing changes, return the list unchanged.
Reply with JSON only: {"reply": 1-3 friendly sentences, "exercises": [{"name","sets","reps","weight","rest","notes","status"?}]}`;
      const user = `Current workout:\n${JSON.stringify(exercises)}\n${history ? `\nConversation so far:\n${history}\n` : ""}\nThey say: ${msg}`;
      const { text, usage } = await claude({ system, maxTokens: 4000, content: [{ type: "text", text: user }] });
      await logUsage(uid, "coach_chat", usage);
      const out = parseJson(text);
      if (!out?.reply) return NextResponse.json({ reply: text.slice(0, 600) || "Sorry, try that again.", exercises });
      const list = Array.isArray(out.exercises) ? out.exercises.slice(0, 15).map((e: any) => ({
        name: String(e.name || "Exercise"), sets: Math.max(1, Math.min(10, Number(e.sets) || 3)), reps: String(e.reps || "10"),
        weight: e.weight ? String(e.weight) : "", rest: e.rest ? String(e.rest) : "", notes: e.notes ? String(e.notes) : "",
        ...(e.status === "swapped" || e.status === "added" ? { status: e.status } : {}),
      })) : exercises;
      return NextResponse.json({ reply: String(out.reply), exercises: list });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "Something went wrong." }, { status: 500 });
  }
}
