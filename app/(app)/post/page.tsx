"use client";
import { AiWorkoutToday, AiMealsToday } from "@/components/AiPostPanels";
import { PlaylistField } from "@/components/WorkoutPlaylist";
import { fmtTimedSec, splitTimedSec, joinTimedSec } from "@/lib/timedFormat";
import { friendlyNetError } from "@/lib/fetchTimeout";
import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { uploadPhoto } from "@/lib/uploadPhoto";
import LiveleeLogo from "@/components/LiveleeLogo";
import { uploadPhotoDirect } from "@/lib/uploadPhotoDirect";
import { compressImage } from "@/lib/compressImage";
import { track } from "@/components/PostHogProvider";
import AIFoodScanner from "@/components/AIFoodScanner";
import { EXERCISES } from "@/lib/exercises";
import { syncGroupChallengeProgressFor, syncMemberChallengeProgressFor } from "@/lib/groupGoalSync";
import { syncGroupBadgesForUser } from "@/lib/groupBadges";
import { BADGES, countEarlyNight } from "@/lib/badges";
import { awardXp } from "@/lib/xp";
import { swimDistance, estimateCardioCalories, type PoolUnit, type BodyMetrics } from "@/lib/calorieEstimate";

import { FitbitConnect } from "@/components/FitbitConnect";
import { FitbitActivityCard } from "@/components/FitbitActivityCard";
import TagPicker, { type TaggedUser } from "@/components/TagPicker";
import LocationPicker, { type Location as PickedLocation } from "@/components/LocationPicker";
import MentionInput from "@/components/MentionInput";
import TemplateBuilder, { type Template as BuilderTemplate, type TemplateExercise } from "@/components/TemplateBuilder";
import FoodFavorites from "@/components/FoodFavorites";
import { fetchSavedSupplements, saveSupplement, bumpSupplementUse, deleteSavedSupplement, saveStack, type SavedSupplement } from "@/lib/savedSupplements";
import SupplementFactsEditor from "@/components/SupplementFactsEditor";
import { saveFood, saveMeal, fetchSavedFoods, type SavedFoodItem, type SavedFood } from "@/lib/savedFoods";

import { BadgeIcon } from "@/components/BadgeIcon";
import { isHealthKitAvailable, isHealthKitConnected, runHealthKitSync } from "@/lib/healthkit";
const C = {
  blue: "#1F5F3F",
  greenLight: "#111811",
  greenMid: "#1B231E",
  gold: "#F5A623",
  text: "#F0F0F0",
  sub: "#9CA3AF",
  white: "#1A1A1A",
  bg: "#0D0D0D",
};

const iStyle = {
  background: "#111111",
  border: `1.5px solid ${C.greenMid}`,
  borderRadius: 10,
  padding: "9px 12px",
  fontSize: 14,
  color: C.text,
  outline: "none",
  width: "100%",
  boxSizing: "border-box" as const,
};

// ── Cardio entry (one logged cardio activity) ───────────────────────────────
// A workout can hold several of these. Each renders its own full <CardioForm>.
type CardioEntry = {
  type: string;            // running | cycling | swimming | rowing | hiit | ...
  runType: string;         // outdoor | treadmill | trail | hiit (running only)
  durMin: string;          // minutes (string for the input)
  durSec: string;          // seconds
  distance: string;        // miles / yards / meters depending on type
  note: string;
  useSwimPool: boolean;
  poolLength: string;
  poolUnit: "ft" | "m" | "yd";
  laps: string;
  resistance: string;      // cycling only: light | moderate | heavy | max
  incline: string;         // walking only: average incline % (string for input)
};

function newCardioEntry(): CardioEntry {
  // Default pool length/unit are pulled from the saved home-pool if present.
  let poolLength = "", poolUnit: "ft" | "m" | "yd" = "yd";
  try {
    const saved = typeof window !== "undefined" ? localStorage.getItem("livelee_home_pool") : null;
    if (saved) { const p = JSON.parse(saved); if (p.length) poolLength = String(p.length); if (p.unit) poolUnit = p.unit; }
  } catch { /* ignore */ }
  return { type: "running", runType: "outdoor", durMin: "", durSec: "", distance: "", note: "", useSwimPool: !!poolLength, poolLength, poolUnit, laps: "", resistance: "moderate", incline: "" };
}

// Small helpers used by the cardio form (mirrors the component versions).
function _combineMinSec(minStr: string, secStr: string): number | null {
  const m = parseInt(minStr) || 0; const s = parseInt(secStr) || 0;
  if (m <= 0 && s <= 0) return null;
  return m + s / 60;
}
function _clampSec(v: string): string {
  const n = v.replace(/[^0-9]/g, "");
  if (n === "") return "";
  return String(Math.min(59, parseInt(n)));
}

// Self-contained form for ONE cardio entry. The parent owns the array and
// passes the entry + an onChange that patches fields + an optional onRemove.
function CardioForm({
  entry, index, onChange, onRemove, bodyMetrics, swimDistanceFn, estCaloriesFn,
}: {
  entry: CardioEntry;
  index: number;
  onChange: (patch: Partial<CardioEntry>) => void;
  onRemove?: () => void;
  bodyMetrics: BodyMetrics | null;
  swimDistanceFn: typeof swimDistance;
  estCaloriesFn: typeof estimateCardioCalories;
}) {
  const durNum = _combineMinSec(entry.durMin, entry.durSec) || 0;
  const distNum = parseFloat(entry.distance) || 0;
  const showPace = ["running", "cycling", "biking", "swimming"].includes(entry.type);
  const distUnit = entry.type === "swimming" ? "yards" : entry.type === "rowing" ? "meters" : "miles";

  const swimRes = entry.type === "swimming" && entry.useSwimPool
    ? swimDistanceFn(parseFloat(entry.laps) || 0, parseFloat(entry.poolLength) || 0, entry.poolUnit as PoolUnit)
    : null;

  let paceText = "";
  if (distNum > 0 && durNum > 0) {
    if (entry.type === "running") {
      const p = durNum / distNum; const m = Math.floor(p); const s = Math.round((p - m) * 60);
      paceText = `${m}:${s.toString().padStart(2, "0")} min/mi`;
    } else if (entry.type === "cycling" || entry.type === "biking") {
      paceText = `${((distNum / durNum) * 60).toFixed(1)} mph`;
    } else if (entry.type === "swimming") {
      const p = (durNum / distNum) * 100; const m = Math.floor(p); const s = Math.round((p - m) * 60);
      paceText = `${m}:${s.toString().padStart(2, "0")} min/100yd`;
    }
  }

  // Calorie estimate. If there's no duration but it's a pool swim with a
  // computed distance, estimate from that distance so swims logged purely by
  // laps still show an approximate burn.
  const swimMeters = swimRes?.meters ?? null;
  const est = bodyMetrics
    ? estCaloriesFn(entry.type, durNum > 0 ? durNum : null, bodyMetrics, null, swimMeters, {
        resistance: entry.type === "cycling" || entry.type === "biking" ? entry.resistance : null,
        inclinePct: entry.type === "walking" && entry.incline ? parseFloat(entry.incline) : null,
      })
    : null;

  return (
    <div style={{ marginBottom: 12, padding: 14, borderRadius: 14, background: "rgba(46,125,84,0.08)", border: `1.5px solid ${C.blue}`, position: "relative" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 800, color: "#4A9D6E" }}>🏃 Cardio{index > 0 ? ` #${index + 1}` : ""}</div>
        {onRemove && (
          <button onClick={onRemove} aria-label="Remove this cardio" style={{ background: "none", border: "none", color: "#9CA3AF", cursor: "pointer", fontSize: 20, lineHeight: 1, padding: 2 }}>×</button>
        )}
      </div>

      <div style={{ marginBottom: 10 }}>
        <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Type</label>
        <select style={iStyle} value={entry.type} onChange={e => onChange({ type: e.target.value })}>
          <option value="running">🏃 Running</option>
          <option value="cycling">🚴 Cycling</option>
          <option value="swimming">🏊 Swimming</option>
          <option value="rowing">🚣 Rowing</option>
          <option value="elliptical">⚡ Elliptical</option>
          <option value="hiit">🔥 HIIT</option>
          <option value="stairclimber">🪜 Stair Climber</option>
          <option value="walking">🚶 Walking</option>
          <option value="hiking">🥾 Hiking</option>
          <option value="other">💪 Other</option>
        </select>
      </div>

      {entry.type === "running" && (
        <div style={{ marginBottom: 10 }}>
          <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Run Type</label>
          <select style={iStyle} value={entry.runType} onChange={e => onChange({ runType: e.target.value })}>
            <option value="outdoor">🌆 Outdoor Run</option>
            <option value="treadmill">🏃 Treadmill</option>
            <option value="trail">🌲 Trail Run</option>
          </select>
        </div>
      )}

      {(entry.type === "cycling" || entry.type === "biking") && (
        <div style={{ marginBottom: 10 }}>
          <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Resistance Level</label>
          <select style={iStyle} value={entry.resistance || "moderate"} onChange={e => onChange({ resistance: e.target.value })}>
            <option value="light">🟢 Light · easy spin</option>
            <option value="moderate">🟡 Moderate · steady effort</option>
            <option value="heavy">🟠 Heavy · hard climb</option>
            <option value="max">🔴 Max · standing sprint</option>
          </select>
          <div style={{ fontSize: 10, color: C.sub, marginTop: 4 }}>Higher resistance increases the calorie estimate.</div>
        </div>
      )}

      {entry.type === "walking" && (
        <div style={{ marginBottom: 10 }}>
          <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Avg Incline (%)</label>
          <input style={iStyle} type="text" inputMode="decimal" placeholder="e.g. 5" value={entry.incline} onChange={e => onChange({ incline: e.target.value.replace(/[^0-9.]/g, "") })} />
          <div style={{ fontSize: 10, color: C.sub, marginTop: 4 }}>Average treadmill or hill grade. Factors into calories (0–15%).</div>
        </div>
      )}

      <div style={{ display: "flex", gap: 10 }}>
        <div style={{ flex: 1 }}>
          <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Duration</label>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="numeric" placeholder="min" value={entry.durMin} onChange={e => onChange({ durMin: e.target.value.replace(/[^0-9]/g, "") })} />
            <span style={{ color: C.sub, fontWeight: 800, fontSize: 16 }}>:</span>
            <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="numeric" placeholder="sec" value={entry.durSec} onChange={e => onChange({ durSec: _clampSec(e.target.value) })} />
          </div>
        </div>
        <div style={{ flex: 1 }}>
          <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Distance ({distUnit})</label>
          <input style={iStyle} type="text" inputMode="decimal" placeholder={entry.type === "swimming" ? "1000" : entry.type === "rowing" ? "2000" : "3.2"} value={entry.distance} onChange={e => onChange({ distance: e.target.value })} disabled={entry.type === "swimming" && entry.useSwimPool} />
        </div>
      </div>

      {entry.type === "swimming" && (
        <div style={{ marginTop: 10, background: "rgba(46,125,84,0.06)", borderRadius: 12, padding: 12, border: `1px solid ${C.blue}` }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: entry.useSwimPool ? 12 : 0 }}>
            <input type="checkbox" checked={entry.useSwimPool} onChange={e => onChange({ useSwimPool: e.target.checked })} style={{ width: 16, height: 16, accentColor: C.blue }} />
            <span style={{ fontSize: 12, fontWeight: 800, color: "#7FBF98" }}>🏊 Track by laps in my pool</span>
          </label>
          {entry.useSwimPool && (
            <>
              <div style={{ display: "flex", gap: 10 }}>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Pool length</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="decimal" placeholder="25" value={entry.poolLength} onChange={e => { onChange({ poolLength: e.target.value }); try { localStorage.setItem("livelee_home_pool", JSON.stringify({ length: e.target.value, unit: entry.poolUnit })); } catch {} }} />
                    <select style={{ ...iStyle, width: 64, flexShrink: 0 }} value={entry.poolUnit} onChange={e => { onChange({ poolUnit: e.target.value as "ft" | "m" | "yd" }); try { localStorage.setItem("livelee_home_pool", JSON.stringify({ length: entry.poolLength, unit: e.target.value })); } catch {} }}>
                      <option value="yd">yd</option>
                      <option value="m">m</option>
                      <option value="ft">ft</option>
                    </select>
                  </div>
                </div>
                <div style={{ flex: 1 }}>
                  <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Laps</label>
                  <input style={iStyle} type="text" inputMode="numeric" placeholder="20" value={entry.laps} onChange={e => onChange({ laps: e.target.value.replace(/[^0-9]/g, "") })} />
                </div>
              </div>
              <div style={{ fontSize: 10, color: C.sub, marginTop: 6 }}>1 lap = there &amp; back (2 pool lengths)</div>
              {swimRes && (
                <div style={{ marginTop: 10, display: "flex", gap: 10 }}>
                  <div style={{ flex: 1, background: "#0D0D0D", borderRadius: 10, padding: "8px 12px", textAlign: "center" }}>
                    <div style={{ fontSize: 18, fontWeight: 900, color: C.gold }}>{swimRes.meters.toLocaleString()}</div>
                    <div style={{ fontSize: 9, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: 0.8 }}>meters</div>
                  </div>
                  <div style={{ flex: 1, background: "#0D0D0D", borderRadius: 10, padding: "8px 12px", textAlign: "center" }}>
                    <div style={{ fontSize: 18, fontWeight: 900, color: C.gold }}>{swimRes.miles.toLocaleString()}</div>
                    <div style={{ fontSize: 9, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: 0.8 }}>miles</div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div style={{ marginTop: 10 }}>
        <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Note</label>
        <input style={iStyle} type="text" placeholder="How'd the cardio feel? (optional)" value={entry.note} onChange={e => onChange({ note: e.target.value })} />
      </div>

      {showPace && (
        <div style={{ marginTop: 10, background: "#0D0D0D", borderRadius: 10, padding: "8px 12px", border: `1px solid ${C.greenMid}` }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 2 }}>Pace · auto-calculated</div>
          <div style={{ fontSize: 14, fontWeight: 800, color: paceText ? C.gold : C.sub }}>{paceText || "Enter distance + duration"}</div>
        </div>
      )}

      {est ? (
        <div style={{ marginTop: 10, background: "rgba(245,158,11,0.08)", borderRadius: 10, padding: "8px 12px", border: `1px solid ${C.gold}` }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: C.sub, textTransform: "uppercase", letterSpacing: 0.8, marginBottom: 2 }}>Calories · estimated</div>
          <div style={{ fontSize: 16, fontWeight: 900, color: C.gold }}>🔥 {est.kcal.toLocaleString()} kcal</div>
        </div>
      ) : ((durNum > 0 || swimMeters) && !bodyMetrics?.body_weight_lbs) ? (
        <div style={{ marginTop: 10, background: "#0D0D0D", borderRadius: 10, padding: "8px 12px", border: `1px dashed ${C.border}` }}>
          <div style={{ fontSize: 11, color: C.sub }}>💡 Add your body metrics in <span style={{ fontWeight: 800, color: "#7FBF98" }}>Stats</span> to see estimated calories burned.</div>
        </div>
      ) : null}
    </div>
  );
}


// `reps` (singular string) is kept for backward compat — it becomes the
// "default" rep count used to seed the per-set repsArr. `repsArr` is the
// new source of truth: one entry per set so users can log pyramid sets
// like 12/8/6 without losing data. Same pattern as `weights`.
type Exercise = { name: string; sets: string; reps: string; weight: string; weights: string[]; repsArr?: string[]; notes?: string; bodyweight?: boolean; timed?: boolean;
  // Ab/finisher circuit: logged as one timed block (name + minutes) instead of
  // the full sets/reps/weight grid. `circuitMinutes` holds the duration, and
  // `circuitMoves` optionally lists the individual exercises in the circuit for
  // users who want to record them.
  isCircuit?: boolean; circuitMinutes?: string; circuitMoves?: string[];
  // Which box on the new-workout screen this exercise belongs to.
  group?: ExGroup;
  // When this exercise was first / last filled in (ISO). Used to time the
  // session automatically: first lift logged → last lift logged.
  at?: string; last?: string;
};
type ExGroup = "lifting" | "abs" | "calisthenics";
type WoSection = "lifting" | "cardio" | "abs" | "calisthenics" | "tag";
type Funnel = "home" | "workoutChoice" | "muscles" | "form";

// "What are you training today?" — the muscle groups a workout targets.
// Saved on the workout (activity_logs.muscle_groups) and counted once per day
// by the profile Activity stats, instead of once per exercise.
const MUSCLE_GROUPS: { k: string; e: string }[] = [
  { k: "Chest", e: "🏋️" }, { k: "Back", e: "🧗" }, { k: "Shoulders", e: "🏔️" },
  { k: "Biceps", e: "💪" }, { k: "Triceps", e: "🦾" }, { k: "Legs", e: "🦵" },
  { k: "Glutes", e: "🍑" }, { k: "Core", e: "🔥" }, { k: "Cardio", e: "🏃" },
  { k: "Full Body", e: "⚡" },
];
const MUSCLE_QUICK_PICKS: { label: string; groups: string[] }[] = [
  { label: "Push day", groups: ["Chest", "Shoulders", "Triceps"] },
  { label: "Pull day", groups: ["Back", "Biceps"] },
  { label: "Leg day", groups: ["Legs", "Glutes"] },
  { label: "Upper", groups: ["Chest", "Back", "Shoulders", "Biceps", "Triceps"] },
  { label: "Lower", groups: ["Legs", "Glutes", "Core"] },
];
const exGroup = (ex: Exercise): ExGroup => ex.group || (ex.isCircuit ? "abs" : "lifting");

function newCircuit(): Exercise {
  return { name: "Ab circuit", sets: "", reps: "", weight: "", weights: [], isCircuit: true, circuitMinutes: "", circuitMoves: [] };
}
type PrevSet = { weight: string; reps: string };
type PrevSession = { date: string; sets: PrevSet[] };
type FoodItem = { name: string; calories: string; protein?: string; carbs?: string; fat?: string; servingSize?: string; qty?: string; photoUrl?: string };
type NutritionGoals = { calories: number; protein: number; carbs: number; fat: number; water_oz: number; monthly_calories?: number; monthly_protein?: number; monthly_carbs?: number; monthly_fat?: number };
type DailyTotals = { calories: number; protein: number; carbs: number; fat: number; water_oz: number };
type LogTab = "workout" | "nutrition" | "wellness";
type MainMode = "log" | "feed";
type PostType = "Workout" | "Nutrition" | "Wellness" | "Achievement" | "Other";
// V2 template shape — the Builder writes `days` (multi-day) but legacy
// templates may only have `exercises` (single-day). Loaders below pick
// whichever is populated. See migration-template-builder.sql for the
// full column list.
type WorkoutTemplate = {
  id: string;
  name: string;
  description?: string | null;
  cover_emoji?: string | null;
  is_public?: boolean;
  use_count?: number;
  days?: Array<{ day_name: string; exercises: Exercise[] }>;
  exercises: Exercise[]; // legacy single-day fallback (always populated)
};
type PRResult = {
  exercise: string;
  weight: number;
  reps: number;
  isNew: boolean;            // true = first-ever PR for this exercise
  previousWeight?: number;   // for the auto-generated feed post: deltas read clearer
  previousReps?: number;     // when we know what they beat
};

// -- Exercise Search Autocomplete Component ----------------------------------
function ExerciseSearchInput({
  value,
  onChange,
  onPick,
  history,
  style,
}: {
  value: string;
  onChange: (name: string) => void;
  onPick?: (name: string) => void;
  history?: string[];
  style: React.CSSProperties;
}) {
  const [query, setQuery] = useState(value);
  const [results, setResults] = useState<{ name: string; sub: string; fromHistory: boolean }[]>([]);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setQuery(value); }, [value]);

  function search(q: string) {
    setQuery(q);
    if (q.length < 2) { setResults([]); setOpen(false); return; }
    const lower = q.toLowerCase();
    // Your own previously-logged exercises come first — tapping one autofills
    // your last sets / reps / weight.
    const hist = (history || [])
      .filter(n => n.toLowerCase().includes(lower))
      .slice(0, 5)
      .map(n => ({ name: n, sub: 'Your history · autofills last sets', fromHistory: true }));
    const seen = new Set(hist.map(h => h.name.toLowerCase()));
    const db = EXERCISES.filter(e =>
      e.name.toLowerCase().includes(lower) ||
      e.category.toLowerCase().includes(lower) ||
      e.muscles.some(m => m.toLowerCase().includes(lower))
    ).filter(e => !seen.has(e.name.toLowerCase()))
      .slice(0, 8)
      .map(e => ({ name: e.name, sub: `${e.category} · ${e.equipment} · ${e.muscles[0]}`, fromHistory: false }));
    const matches = [...hist, ...db].slice(0, 8);
    setResults(matches);
    setOpen(matches.length > 0);
  }

  function select(name: string) {
    setQuery(name);
    onChange(name);
    onPick?.(name);
    setResults([]);
    setOpen(false);
  }

  // Close dropdown on outside click
  useEffect(() => {
    function handle(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, []);

  return (
    <div ref={containerRef} style={{ position: 'relative', flex: 1 }}>
      <input
        style={style}
        placeholder="Search exercise or muscle..."
        value={query}
        onChange={e => search(e.target.value)}
        onFocus={() => query.length >= 2 && results.length > 0 && setOpen(true)}
        onBlur={() => { if (query && query !== value) onChange(query); }}
        autoComplete="off"
      />
      {open && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 999,
          background: '#111811', border: '1.5px solid #1F5F3F', borderRadius: 12,
          boxShadow: '0 8px 32px rgba(46,125,84,0.25)', overflow: 'hidden', marginTop: 4,
        }}>
          {results.map((ex, i) => (
            <button
              key={i}
              onMouseDown={() => select(ex.name)}
              style={{
                display: 'block', width: '100%', textAlign: 'left',
                padding: '10px 14px', border: 'none', background: 'transparent',
                cursor: 'pointer', borderBottom: i < results.length - 1 ? '1px solid #1B231E' : 'none',
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 13, color: '#F0F0F0', display: 'flex', alignItems: 'center', gap: 6 }}>
                {ex.fromHistory && <span style={{ fontSize: 11 }}>⭐</span>}{ex.name}
              </div>
              <div style={{ fontSize: 11, color: ex.fromHistory ? '#4A9D6E' : '#9CA3AF', marginTop: 1 }}>
                {ex.sub}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// -- Food library search (FIT-74) -------------------------------------------
// Searches the USDA food library (everyday foods like "Chicken breast,
// grilled") through /api/food-search, plus Open Food Facts for branded
// products. All numbers come back per 100 g; picking a food opens a portion
// row (oz, g, lb, or USDA portions like "1 breast") and the facts scale to it.
type FoodSearchResult = {
  name: string;
  brand: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  servingSize: string;
};
type LibFood = {
  id: string; name: string; brand: string;
  calories: number; protein: number; carbs: number; fat: number; // per 100 g
  portions: { label: string; grams: number }[];
};
const UNIT_GRAMS: Record<string, number> = { oz: 28.3495, g: 1, lb: 453.592 };

function FoodSearchInput({
  onSelect,
}: {
  onSelect: (food: FoodSearchResult) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LibFood[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [picked, setPicked] = useState<LibFood | null>(null);
  const [amount, setAmount] = useState("4");
  const [unit, setUnit] = useState("oz");
  const containerRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);

  async function searchBranded(q: string): Promise<LibFood[]> {
    try {
      const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&json=1&page_size=8&fields=code,product_name,nutriments,serving_size,serving_quantity,brands`;
      const res = await fetch(url);
      const data = await res.json();
      return (data.products || [])
        .filter((p: any) => p.product_name && p.nutriments)
        .map((p: any) => {
          const n = p.nutriments;
          const kcal = n['energy-kcal_100g'] || (n['energy_100g'] ? n['energy_100g'] / 4.184 : 0);
          const sq = Number(p.serving_quantity);
          return {
            id: `off-${p.code || p.product_name}`,
            name: p.product_name, brand: p.brands || '',
            calories: Math.round(kcal || 0),
            protein: Math.round((n.proteins_100g || 0) * 10) / 10,
            carbs: Math.round((n.carbohydrates_100g || 0) * 10) / 10,
            fat: Math.round((n.fat_100g || 0) * 10) / 10,
            portions: sq > 0 ? [{ label: `1 serving${p.serving_size ? ` (${p.serving_size})` : ''}`, grams: sq }] : [],
          } as LibFood;
        })
        .filter((f: LibFood) => f.calories > 0 || f.protein > 0);
    } catch { return []; }
  }

  function search(q: string) {
    setQuery(q);
    setPicked(null);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (q.trim().length < 2) { setResults([]); setOpen(false); return; }
    debounceRef.current = setTimeout(async () => {
      const seq = ++seqRef.current;
      setSearching(true);
      const [lib, branded] = await Promise.all([
        fetch(`/api/food-search?q=${encodeURIComponent(q.trim())}`).then(r => r.json()).then(d => (d.foods || []) as LibFood[]).catch(() => [] as LibFood[]),
        searchBranded(q.trim()),
      ]);
      if (seq !== seqRef.current) return;
      const all = [...lib, ...branded.slice(0, Math.max(3, 12 - lib.length))];
      setResults(all);
      setOpen(all.length > 0);
      setSearching(false);
    }, 350);
  }

  function pick(food: LibFood) {
    setPicked(food);
    setOpen(false);
    if (food.portions.length) { setUnit(`p:0`); setAmount("1"); }
    else { setUnit("oz"); setAmount("4"); }
  }

  const grams = (() => {
    const n = parseFloat(amount) || 0;
    if (!picked) return 0;
    if (unit.startsWith("p:")) { const p = picked.portions[parseInt(unit.slice(2))]; return p ? n * p.grams : 0; }
    return n * (UNIT_GRAMS[unit] || 0);
  })();
  const scaled = picked ? {
    calories: Math.round(picked.calories * grams / 100),
    protein: Math.round(picked.protein * grams / 10) / 10,
    carbs: Math.round(picked.carbs * grams / 10) / 10,
    fat: Math.round(picked.fat * grams / 10) / 10,
  } : null;

  function add() {
    if (!picked || !scaled || grams <= 0) return;
    const n = parseFloat(amount) || 0;
    const unitLabel = unit.startsWith("p:") ? (picked.portions[parseInt(unit.slice(2))]?.label || "serving") : unit;
    const servingSize = unit.startsWith("p:") ? (n === 1 ? unitLabel : `${n} × ${unitLabel}`) : `${n} ${unitLabel}`;
    onSelect({ name: picked.name, brand: picked.brand, ...scaled, servingSize });
    setPicked(null); setQuery(""); setResults([]);
  }

  useEffect(() => {
    function handle(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, []);

  const fieldStyle = { background: "#111111", border: "1.5px solid #1B231E", borderRadius: 10, padding: "9px 10px", fontSize: 14, color: "#F0F0F0", outline: "none", boxSizing: "border-box" as const };

  return (
    <div ref={containerRef} style={{ position: 'relative', marginBottom: 14 }}>
      <div style={{ position: 'relative' }}>
        <input
          style={{ ...fieldStyle, padding: "9px 12px 9px 38px", width: "100%" }}
          placeholder="Search foods (e.g. grilled chicken, oats)..."
          value={query}
          onChange={e => search(e.target.value)}
          onFocus={() => results.length > 0 && !picked && setOpen(true)}
          autoComplete="off"
        />
        <div style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', fontSize: 14 }}>
          {searching ? '⌛' : '🔍'}
        </div>
      </div>
      {open && results.length > 0 && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 999,
          background: '#111811', border: '1.5px solid #1F5F3F', borderRadius: 12,
          boxShadow: '0 8px 32px rgba(46,125,84,0.25)', overflowY: 'auto', maxHeight: 'min(360px, 55vh)', marginTop: 4,
        }}>
          {results.map((food, i) => (
            <button
              key={food.id + i}
              onMouseDown={e => { e.preventDefault(); pick(food); }}
              style={{
                display: 'block', width: '100%', textAlign: 'left',
                padding: '10px 14px', border: 'none', background: 'transparent',
                cursor: 'pointer', borderBottom: i < results.length - 1 ? '1px solid #1B231E' : 'none',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13, color: '#F0F0F0' }}>{food.name}</div>
                  {food.brand && <div style={{ fontSize: 11, color: '#9CA3AF', marginTop: 1 }}>{food.brand}</div>}
                  <div style={{ fontSize: 11, color: '#4A9D6E', marginTop: 2 }}>
                    per 100 g · {food.protein}g P · {food.carbs}g C · {food.fat}g F
                  </div>
                </div>
                <div style={{ fontWeight: 800, fontSize: 14, color: '#F5A623', flexShrink: 0 }}>
                  {food.calories} cal
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
      {picked && scaled && (
        <div style={{ marginTop: 8, background: '#0D0D0D', border: '1.5px solid #1F5F3F', borderRadius: 12, padding: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start', marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14, color: '#F0F0F0', minWidth: 0 }}>{picked.name}</div>
            <button onClick={() => setPicked(null)} aria-label="Cancel" style={{ background: 'transparent', border: 'none', color: '#9CA3AF', fontSize: 18, cursor: 'pointer', lineHeight: 1, padding: 0 }}>×</button>
          </div>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <input type="number" inputMode="decimal" min={0} step="any" value={amount} onChange={e => setAmount(e.target.value)}
              style={{ ...fieldStyle, width: 90, flexShrink: 0, textAlign: 'center', fontWeight: 800 }} />
            <select value={unit} onChange={e => setUnit(e.target.value)} style={{ ...fieldStyle, flex: 1, minWidth: 0 }}>
              {picked.portions.map((p, i) => <option key={i} value={`p:${i}`}>{p.label} ({Math.round(p.grams)} g)</option>)}
              <option value="oz">oz</option>
              <option value="g">grams</option>
              <option value="lb">lb</option>
            </select>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 12, color: '#9CA3AF' }}>
              <span style={{ color: '#F5A623', fontWeight: 800, fontSize: 14 }}>{scaled.calories} cal</span>
              {' · '}{scaled.protein}g P · {scaled.carbs}g C · {scaled.fat}g F
            </div>
            <button onClick={add} disabled={grams <= 0}
              style={{ background: 'linear-gradient(135deg,#1F5F3F,#4A9D6E)', border: 'none', borderRadius: 10, padding: '9px 18px', color: '#fff', fontWeight: 800, fontSize: 13, cursor: grams > 0 ? 'pointer' : 'default', opacity: grams > 0 ? 1 : 0.5 }}>
              + Add
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// Standardized workout categories — the source of truth for stats, badges, rivalries.
// Each category defines which detail fields the form should show.
//    distance: show a distance input (mi/km/laps/meters)
//    pace:     auto-compute and display pace from distance/duration
//    sets:     show the full exercises/sets/reps/weight UI
//    paceUnit: how to label the auto-computed pace
type WorkoutCategory = {
  id: string;        // stored in workout_category column
  label: string;     // shown in dropdown
  emoji: string;
  distance?: boolean;
  distanceUnit?: string;
  pace?: boolean;
  paceUnit?: string;
  sets?: boolean;
};

const WORKOUT_CATEGORIES: WorkoutCategory[] = [
  { id: "running",  label: "Running",  emoji: "🏃", distance: true,  distanceUnit: "miles", pace: true, paceUnit: "min/mi"   },
  { id: "walking",  label: "Walking",  emoji: "🚶", distance: true,  distanceUnit: "miles" },
  { id: "biking",   label: "Biking",   emoji: "🚴", distance: true,  distanceUnit: "miles", pace: true, paceUnit: "mph"      },
  { id: "swimming", label: "Swimming", emoji: "🏊", distance: true,  distanceUnit: "yards", pace: true, paceUnit: "min/100yd"},
  { id: "rowing",   label: "Rowing",   emoji: "🚣", distance: true,  distanceUnit: "meters" },
  { id: "lifting",  label: "Lifting",  emoji: "🏋️", sets: true                                                               },
  { id: "hiit",     label: "HIIT",     emoji: "🔥",                                                                           },
  { id: "yoga",     label: "Yoga",     emoji: "🧘",                                                                           },
  { id: "pilates",  label: "Pilates",  emoji: "🤸",                                                                           },
  { id: "boxing",   label: "Boxing",   emoji: "🥊",                                                                           },
  { id: "sports",   label: "Sports",   emoji: "🏀",                                                                           },
  { id: "other",    label: "Other",    emoji: "💪", distance: true,  distanceUnit: "miles", sets: true                        },
];

// Wellness kept for recovery / mindfulness / passive activities. Yoga and
// Walking moved to workout categories since they burn calories and improve
// fitness. Sleep stays here — it's tracking, not exercise.
// ── Wellness types grouped into categories ─────────────────────────────────
// Grouped for the <optgroup> display in the wellness picker. Order within each
// group reflects rough popularity. The flat WELLNESS_TYPES list (kept for
// backwards compat with anywhere else that imports it) is the union of all groups.
const WELLNESS_GROUPS: { label: string; types: string[] }[] = [
  { label: "🌬️ Recovery & Therapy", types: [
    "Cold Plunge", "Sauna", "Infrared Sauna", "Steam Room", "Red Light Therapy",
    "Hyperbaric Oxygen", "Cryotherapy", "Compression Therapy", "Massage",
    "Chiropractic", "Float Tank", "Acupuncture", "Cupping",
  ]},
  { label: "🧘 Mind & Stress", types: [
    "Meditation", "Breathwork", "Yoga Nidra", "Journaling", "Therapy", "Sound Bath",
  ]},
  { label: "🛌 Sleep & Rest", types: ["Sleep", "Nap"] },
  { label: "🤸 Mobility & Bodywork", types: ["Stretching", "Foam Rolling", "Mobility Work"] },
  { label: "🍽️ Diet & Body", types: ["Fasting", "Hydration Goal"] },
  { label: "☀️ Outdoor & Light", types: ["Sunlight Exposure", "Grounding", "Nature Walk"] },
  { label: "Other", types: ["Other"] },
];
const WELLNESS_TYPES = WELLNESS_GROUPS.flatMap(g => g.types);
// Boxed wellness flow: four categories, each a grid of activity boxes.
// (Naps, sunlight, grounding, etc. were dropped to keep this focused.)
type WlCat = "recovery" | "mind" | "body" | "fasting";
const WL_CATS: { key: WlCat; label: string; emoji: string; sub: string; types: string[] }[] = [
  { key: "recovery", label: "Recovery", emoji: "🧊", sub: "Sauna, cold plunge, red light…", types: [
    "Sauna", "Cold Plunge", "Infrared Sauna", "Steam Room", "Red Light Therapy", "Cryotherapy",
    "Hyperbaric Oxygen", "Compression Therapy", "Float Tank",
  ]},
  { key: "mind", label: "Mind & stress", emoji: "🧠", sub: "Meditation, breathwork, journaling…", types: [
    "Meditation", "Breathwork", "Journaling", "Yoga Nidra", "Sound Bath", "Therapy",
  ]},
  { key: "body", label: "Body work", emoji: "💆", sub: "Massage, stretching, mobility…", types: [
    "Massage", "Stretching", "Foam Rolling", "Mobility Work", "Chiropractic", "Acupuncture", "Cupping",
  ]},
  { key: "fasting", label: "Fasting", emoji: "⏳", sub: "12+ hour fasts", types: ["Fasting"] },
];
const WL_EMOJI: Record<string, string> = {
  "Sauna": "🔥", "Cold Plunge": "🧊", "Infrared Sauna": "🌅", "Steam Room": "♨️", "Red Light Therapy": "🔴",
  "Cryotherapy": "❄️", "Hyperbaric Oxygen": "💎", "Compression Therapy": "🦿", "Float Tank": "🌊",
  "Meditation": "🧘", "Breathwork": "🌬️", "Journaling": "📓", "Yoga Nidra": "🕉️", "Sound Bath": "🎵", "Therapy": "💬",
  "Massage": "💆", "Stretching": "🤸", "Foam Rolling": "🌀", "Mobility Work": "🦵", "Chiropractic": "🦴",
  "Acupuncture": "📍", "Cupping": "🟣", "Fasting": "⏳",
};
const wlCatOf = (t: string): WlCat | null => {
  const k = t.toLowerCase();
  for (const c of WL_CATS) if (c.types.some(x => x.toLowerCase() === k)) return c.key;
  return null;
};
const MEAL_TYPES = ["Breakfast", "Lunch", "Dinner", "Snack", "Pre-workout", "Post-workout"];
const MEAL_BOXES = ["Breakfast", "Lunch", "Dinner", "Snack"];
// PRs no longer auto-post to the feed (the in-app PR celebration still shows).
const POST_PRS_TO_FEED = false;
const MEAL_EMOJI: Record<string, string> = { Breakfast: "🍳", Lunch: "🥪", Dinner: "🍝", Snack: "🍎" };
const POST_TYPES: PostType[] = ["Workout", "Nutrition", "Wellness", "Achievement", "Other"];

function PostPageInner({ onDone }: { onDone: () => void }) {
  const { user } = useAuth();
  const router = useRouter();
  const [mainMode, setMainMode] = useState<MainMode>("log");
  const [logTab, setLogTab] = useState<LogTab>("workout");
  // ── Box-funnel navigation ──
  // home → (Workout → workoutChoice → hub/sections) | Meal | Wellness | Post.
  const [funnel, setFunnel] = useState<Funnel>("home");
  const [muscleGroups, setMuscleGroups] = useState<string[]>([]);
  const [lastMuscles, setLastMuscles] = useState<string[] | null>(null);
  const [woSection, setWoSection] = useState<WoSection | null>(null);
  const [addPickOpen, setAddPickOpen] = useState(false);
  // Apple Health sync from the workout screen (iPhone app only).
  const [hkAvail, setHkAvail] = useState(false);
  useEffect(() => { setHkAvail(isHealthKitAvailable()); }, []);
  const [hkSync, setHkSync] = useState<{ busy: boolean; msg: string | null; ok?: boolean }>({ busy: false, msg: null });
  async function syncAppleHealth() {
    if (!user || hkSync.busy) return;
    // Not connected yet → the Apple Health settings page owns the permission
    // flow (App Store 5.1.1 wording rules), so send them there.
    if (!isHealthKitConnected(user.id)) { router.push("/settings/healthkit"); return; }
    setHkSync({ busy: true, msg: null });
    try {
      const r = await runHealthKitSync(user.id, { minDays: 7 });
      const nw = r.newWorkouts || [];
      if (nw.length) setHkSync({ busy: false, ok: true, msg: `Imported ${nw.length === 1 ? "" : nw.length + " workouts: "}${nw.join(", ")}` });
      else if (r.errors.length) setHkSync({ busy: false, ok: false, msg: "Couldn't finish syncing. Try again in a minute." });
      else setHkSync({ busy: false, ok: true, msg: "Up to date — no new workouts in Apple Health" });
    } catch {
      setHkSync({ busy: false, ok: false, msg: "Couldn't finish syncing. Try again in a minute." });
    }
  }
  const [resumedLabel, setResumedLabel] = useState<string | null>(null);
  const [recentWorkouts, setRecentWorkouts] = useState<{ today: { id: string; type: string } | null; yesterday: { id: string; type: string } | null } | null>(null);
  const [saved, setSaved] = useState(false);
  const [posted, setPosted] = useState(false);
  // Newly-awarded badge IDs from the auto-award engine. Set after a successful
  // activity log; the saved-confirmation screen reads this to render a toast
  // celebrating new tier unlocks.
  const [newBadges, setNewBadges] = useState<string[]>([]);
  const [isPrivate, setIsPrivate] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const doneTimerRef = useRef<any>(null); // hard lock · prevents double-submit even with rapid clicks

  // Workout state
  const [woCategory, setWoCategory] = useState("lifting"); // primary category; drives stats/badges/rivalries
  const [woType, setWoType] = useState("");                 // user-facing workout NAME ("Push Day A")
  // Optional time of day the workout actually happened. Stored as "HH:MM"
  // (24h). When empty, save uses now(). When set, save uses today's date at
  // that time so the activity card and feed show the correct time.
  const [woTime, setWoTime] = useState("");
  // Optional date the workout actually happened. Stored as "YYYY-MM-DD".
  // Empty = today (current behavior). When set, save uses that date.
  // Validated to be within the last 3 calendar days. Set up below in
  // the UI block — woDateMin / woDateMax build the picker bounds.
  const [woDate, setWoDate] = useState("");
  const [woDuration, setWoDuration] = useState("");
  // Seconds companions for the workout duration inputs. Minutes stay in the
  // existing *Duration fields; these hold the 0–59 seconds portion so users can
  // log e.g. 17:22. Combined into decimal minutes on save (min + sec/60).
  // Wellness durations intentionally stay minutes-only.
  const [woDurationSec, setWoDurationSec] = useState("");

  // ── Duration helpers (min + sec → decimal minutes, and back for display) ──
  // We keep storing workout_duration_min as a number, but now it can carry a
  // fractional part (17:22 → 17 + 22/60 = 17.3667). This keeps pace math
  // accurate and leaves all existing whole-minute logs untouched.
  function combineMinSec(minStr: string, secStr: string): number | null {
    const min = parseInt(minStr || "0", 10);
    const sec = parseInt(secStr || "0", 10);
    const m = isNaN(min) ? 0 : min;
    const s = isNaN(sec) ? 0 : Math.min(Math.max(sec, 0), 59); // clamp 0–59
    if (m === 0 && s === 0 && !minStr && !secStr) return null;
    if (m === 0 && s === 0) return null;
    // Round to 4 decimals so we don't store float noise.
    return Math.round((m + s / 60) * 10000) / 10000;
  }
  // Sanitize a seconds text input to 0–59 (digits only).
  function clampSecInput(v: string): string {
    const digits = v.replace(/[^0-9]/g, "").slice(0, 2);
    if (digits === "") return "";
    const n = Math.min(parseInt(digits, 10), 59);
    return String(n);
  }
  // Split a stored duration (decimal minutes, possibly a string) back into
  // [minStr, secStr] for the edit form. Whole numbers → ["45",""]; fractional
  // → ["17","22"]. Used when loading an existing log to edit.
  function splitMinSec(val: any): [string, string] {
    if (val == null || val === "") return ["", ""];
    const num = typeof val === "number" ? val : parseFloat(String(val));
    if (isNaN(num) || num <= 0) return ["", ""];
    const min = Math.floor(num);
    const sec = Math.round((num - min) * 60);
    // Rounding can push to 60 — carry into minutes.
    if (sec === 60) return [String(min + 1), ""];
    return [String(min), sec > 0 ? String(sec) : ""];
  }
  const [woDistance, setWoDistance] = useState("");         // distance for cardio categories
  const [exercises, setExercises] = useState<Exercise[]>([]);
  // ── Auto session timer ──────────────────────────────────────────────────
  // Stamp each exercise the first time it's filled in (`at`) and every time
  // it's changed (`last`). Session time = first lift logged → last lift logged.
  const exPrevRef = useRef<string[]>([]);
  useEffect(() => {
    const key = (e: Exercise) => JSON.stringify([e.name, e.sets, e.weights, e.repsArr, e.circuitMinutes, e.circuitMoves]);
    const prev = exPrevRef.current;
    const now = new Date().toISOString();
    let changed = false;
    const next = exercises.map((e, i) => {
      const k = key(e);
      if (prev[i] !== undefined && prev[i] !== k && (e.name || "").trim()) { changed = true; return { ...e, at: e.at || now, last: now }; }
      return e;
    });
    exPrevRef.current = exercises.map(key);
    if (changed) setExercises(next);
  }, [exercises]);
  // Minutes from the first lift logged to the last (null if it was all entered at once).
  const autoLiftMin = useMemo(() => {
    const at = exercises.map((e) => e.at).filter(Boolean).map((x) => Date.parse(x as string));
    const last = exercises.map((e) => e.last || e.at).filter(Boolean).map((x) => Date.parse(x as string));
    if (!at.length) return null;
    const span = (Math.max(...last) - Math.min(...at)) / 60000;
    return span >= 5 && span <= 300 ? Math.round(span) : null;
  }, [exercises]);
  const autoLiftRange = useMemo(() => {
    if (!autoLiftMin) return "";
    const at = exercises.map((e) => e.at).filter(Boolean).map((x) => Date.parse(x as string));
    const last = exercises.map((e) => e.last || e.at).filter(Boolean).map((x) => Date.parse(x as string));
    const f = (t: number) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return `${f(Math.min(...at))} → ${f(Math.max(...last))}`;
  }, [exercises, autoLiftMin]);
  // Which exercise box is open for editing (index into `exercises`); null = the box grid.
  const [openEx, setOpenEx] = useState<number | null>(null);
  const exCountRef = useRef(0);
  useEffect(() => { setOpenEx(null); }, [woSection]);
  // If the open exercise gets removed (× button), go back to the grid.
  useEffect(() => {
    if (openEx !== null && exercises.length < exCountRef.current) setOpenEx(null);
    exCountRef.current = exercises.length;
  }, [exercises.length, openEx]);
  const [prevSessions, setPrevSessions] = useState<Record<string, PrevSession | null>>({});
  // Cache of the user's previously-logged exercises (most recent set data per
  // name) — powers autocomplete suggestions and one-tap autofill of last
  // sets/reps/weight on the post form.
  const [exerciseHistory, setExerciseHistory] = useState<Record<string, { name: string; sets: string; weights: string[]; repsArr: string[]; weight: string; reps: string; bodyweight?: boolean }>>({});
  const [cardioType, setCardioType] = useState("");
  const [cardioDuration, setCardioDuration] = useState("");
  const [cardioDistance, setCardioDistance] = useState("");
  const [woNotes, setWoNotes] = useState("");
  const [woPhoto, setWoPhoto] = useState<string | null>(null);
  // "Outdoors" switch — counts toward outdoor challenge tasks (75 Hard).
  const [woOutdoor, setWoOutdoor] = useState(false);
  // Spotify / Apple Music / YouTube link shown on the workout card (FIT-89).
  const [woPlaylist, setWoPlaylist] = useState("");

  // Combined-workout toggles — when on, the form shows BOTH a cardio block
  // and an exercises block in the same workout entry. Lets users log
  // "ran 2 miles AND did chest day" as one log instead of two.
  // Cardio block uses cardioSubcategory + cardioBlockDuration + cardioBlockDistance
  // (decoupled from woCategory/woDuration/woDistance which now serve "single mode")
  const [includeCardio, setIncludeCardio] = useState(false);
  const [includeLifting, setIncludeLifting] = useState(true);

  // ── Multiple cardio entries ───────────────────────────────────────────────
  // A workout can hold several cardio activities, each its own full form
  // (type, duration, distance, swim pool, note…). Start with one blank entry.
  const [cardios, setCardios] = useState<CardioEntry[]>([newCardioEntry()]);

  function patchCardio(index: number, patch: Partial<CardioEntry>) {
    setCardios(prev => prev.map((c, i) => i === index ? { ...c, ...patch } : c));
  }
  function addCardio() {
    setCardios(prev => [...prev, newCardioEntry()]);
  }
  function removeCardio(index: number) {
    setCardios(prev => prev.length <= 1 ? prev : prev.filter((_, i) => i !== index));
  }

  // User's private body metrics (for cardio calorie estimation). Loaded once.
  const [bodyMetrics, setBodyMetrics] = useState<BodyMetrics | null>(null);
  useEffect(() => {
    if (!user) return;
    supabase
      .from("users")
      .select("body_weight_lbs,height_in,date_of_birth,biological_sex,resting_hr,body_fat_pct,lean_mass_lbs,bmr_kcal")
      .eq("id", user.id)
      .single()
      .then(({ data }: any) => { if (data) setBodyMetrics(data); })
      .catch(() => {});
  }, [user]);

  // Convert ONE CardioEntry (form shape) into the saved entry shape, with all
  // computed fields (meters/miles/pace/calories). Returns null if empty.
  function cardioEntryToPayload(c: CardioEntry): any | null {
    const durNum = _combineMinSec(c.durMin, c.durSec) || 0;
    const distNum = parseFloat(c.distance) || 0;
    const swimRes = c.type === "swimming" && c.useSwimPool
      ? swimDistance(parseFloat(c.laps) || 0, parseFloat(c.poolLength) || 0, c.poolUnit as PoolUnit)
      : null;
    if (durNum <= 0 && distNum <= 0 && !swimRes) return null;

    const entry: any = {
      type: c.type,
      distance: c.distance || null,
      duration: durNum > 0 ? durNum : null,
    };
    if (swimRes) {
      entry.pool_length = parseFloat(c.poolLength) || null;
      entry.pool_unit = c.poolUnit;
      entry.laps = parseInt(c.laps) || null;
      entry.meters = swimRes.meters;
      entry.miles = swimRes.miles;
    }
    const estSwimMeters = swimRes ? swimRes.meters : null;
    if (bodyMetrics && (durNum > 0 || estSwimMeters)) {
      const est = estimateCardioCalories(c.type, durNum > 0 ? durNum : null, bodyMetrics, null, estSwimMeters, {
        resistance: c.type === "cycling" || c.type === "biking" ? c.resistance : null,
        inclinePct: c.type === "walking" && c.incline ? parseFloat(c.incline) : null,
      });
      if (est) { entry.est_calories = est.kcal; entry.est_calories_method = est.method; }
    }
    if (c.type === "running") entry.run_type = c.runType;
    if ((c.type === "cycling" || c.type === "biking") && c.resistance) entry.resistance = c.resistance;
    if (c.type === "walking" && c.incline) entry.incline = parseFloat(c.incline) || null;
    if (c.note.trim()) entry.note = c.note.trim();
    if (distNum > 0 && !entry.miles) entry.miles = distNum;
    if (distNum > 0 && durNum > 0) {
      if (c.type === "running") entry.pace_min_per_mile = durNum / distNum;
      else if (c.type === "cycling" || c.type === "biking") entry.mph = (distNum / durNum) * 60;
      else if (c.type === "swimming") entry.pace_min_per_100 = (durNum / distNum) * 100;
    }
    return entry;
  }

  // All non-empty cardio entries as save payloads.
  function buildCardioPayload(): any[] {
    return cardios.map(cardioEntryToPayload).filter(Boolean) as any[];
  }
  // Optional free-text note (legacy single-field — kept for other code paths).
  const [cardioNote, setCardioNote] = useState("");
  // Duration for the "Or a different type" block (HIIT/yoga/sports/etc).
  // Kept separate from woDuration (which is the lifting block's duration)
  // so users can have BOTH "Sports + Lifting" with independent times.
  const [otherTypeDuration, setOtherTypeDuration] = useState("");
  const [otherTypeDurationSec, setOtherTypeDurationSec] = useState("");

  // ── AI Plan import state ──────────────────────────────────────────────
  // The AI Plan page persists the most recent plan to localStorage when
  // the user generates one. We read it here so users can import any of
  // the plan's training days as a starting point for their workout post.
  // After import, `loadedPlanLabel` shows a banner identifying the day.
  const [aiPlan, setAiPlan] = useState<any | null>(null);
  const [showPlanPicker, setShowPlanPicker] = useState(false);
  const [loadedPlanLabel, setLoadedPlanLabel] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("fit_ai_plan");
      if (raw) {
        const saved = JSON.parse(raw);
        if (saved?.plan) setAiPlan(saved.plan);
      }
    } catch { /* corrupt cache, ignore */ }
  }, []);

  // PR + Template state
  const [newPRs, setNewPRs] = useState<PRResult[]>([]);
  const [templates, setTemplates] = useState<WorkoutTemplate[]>([]);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [templateName, setTemplateName] = useState("");
  const [templateSaving, setTemplateSaving] = useState(false);
  const [templateDropdownOpen, setTemplateDropdownOpen] = useState(false);
  // Inside the Load Template dropdown, multi-day templates expand
  // inline to show a Day 1 / Day 2 / Day 3 picker (mirroring Joey's
  // "browse → pick a day" spec). Tracks which template id is currently
  // expanded; only one expanded at a time.
  const [expandedTemplateId, setExpandedTemplateId] = useState<string | null>(null);
  // V2 Template Builder — full-screen modal for multi-day templates
  // with description + cover emoji. The legacy showSaveTemplate inline
  // input above still ships for back-compat (if migration hasn't run)
  // but the Builder is the new authoring path.
  const [builderOpen, setBuilderOpen] = useState(false);
  // When the user taps "Save current as Template" we pre-fill Day 1
  // with their current workout-form exercises. When they tap "Build
  // Template" from a blank slate we leave this empty.
  const [builderInitialDay1, setBuilderInitialDay1] = useState<TemplateExercise[] | undefined>(undefined);

  // Today's workout resume state
  const [todayLog, setTodayLog] = useState<{ id: string; type: string } | null>(null);
  const [todayLogId, setTodayLogId] = useState<string | null>(null);

  // Nutrition state
  const [mealType, setMealType] = useState("Breakfast");
  // Nutrition funnel: null = Meals/Supplements boxes; "meals" → meal boxes → a meal page.
  const [nutSection, setNutSection] = useState<null | "meals" | "supplements">(null);
  const [nutMeal, setNutMeal] = useState<string | null>(null);
  // Unsaved per-meal drafts, so hopping between Breakfast/Lunch/… doesn't mix foods.
  const mealDraftsRef = useRef<Record<string, { items: FoodItem[]; notes: string }>>({});
  const [favMealName, setFavMealName] = useState("");
  const [favMealMsg, setFavMealMsg] = useState<string | null>(null);
  const [favMealBusy, setFavMealBusy] = useState(false);
  // Supplements logged with this nutrition entry. Each is { name, photo_url }
  // (photo_url is a data: URL until save, when it's uploaded). favId, when
  // present, links this back to the saved favorite it came from so we can
  // bump that favorite's use_count on save.
  const [supplements, setSupplements] = useState<{ name: string; photo_url: string | null; favId?: string; favCount?: number; ingredients?: any[] | null; serving_size?: string | null }[]>([]);
  const [factsEditFor, setFactsEditFor] = useState<SavedSupplement | null>(null);
  const [showAllSupps, setShowAllSupps] = useState(false);
  const [suppName, setSuppName] = useState("");
  const [suppPhoto, setSuppPhoto] = useState<string | null>(null);
  // Saved supplement favorites (one-tap re-add), mirrors food favorites.
  const [suppFavorites, setSuppFavorites] = useState<SavedSupplement[]>([]);
  const [suppFavRefresh, setSuppFavRefresh] = useState(0);
  const [foodItems, setFoodItems] = useState<FoodItem[]>([]);
  // Add a food, but if the same food (by name + calories) is already in the
  // list, just bump its quantity instead of adding a duplicate row — so
  // logging the same favorite twice shows one row as "×2" (one photo), not two.
  const addOrIncrementFood = (item: FoodItem) => {
    setFoodItems(f => {
      const key = (item.name || '').trim().toLowerCase();
      const idx = key
        ? f.findIndex(x => (x.name || '').trim().toLowerCase() === key && String(x.calories ?? '') === String(item.calories ?? ''))
        : -1;
      if (idx >= 0) {
        const add = parseInt(item.qty || '1') || 1;
        return f.map((x, j) => j === idx ? { ...x, qty: String((parseInt(x.qty || '1') || 1) + add) } : x);
      }
      return [...f, item];
    });
  };
  // Bumped after star-to-save so the FoodFavorites bar re-fetches.
  const [favoritesRefreshKey, setFavoritesRefreshKey] = useState(0);
  // Autocomplete: the user's previously-logged foods, used to suggest matches
  // as they type a food name so they can one-tap autofill name + macros from
  // the last time they logged it. Loaded once; refreshed when a new favorite
  // is saved (favoritesRefreshKey).
  const [savedFoodsList, setSavedFoodsList] = useState<SavedFood[]>([]);
  // Index of the food-item row whose name field is currently focused, so the
  // suggestions dropdown only renders under the active input. null = none.
  const [foodAutofillIdx, setFoodAutofillIdx] = useState<number | null>(null);
  useEffect(() => {
    if (!user?.id) return;
    fetchSavedFoods(user.id).then(setSavedFoodsList).catch(() => {});
  }, [user?.id, favoritesRefreshKey]);
  const [protein, setProtein] = useState("");
  const [carbs, setCarbs] = useState("");
  const [fat, setFat] = useState("");
  const [water, setWater] = useState("");
  const [nutNotes, setNutNotes] = useState("");
  const [nutPhoto, setNutPhoto] = useState<string | null>(null);
  // AI food scanner modal state. When open, shows the photo→nutrition flow.
  const [showAIScanner, setShowAIScanner] = useState(false);
  const [mealPhotos, setMealPhotos] = useState<Record<string, string>>({});
  // Photos attached to individual food items (from logged favorites or the
  // per-row 📷 button). Keyed by food name → photo URL. These get merged into
  // the nutrition log's photo_url on save, so a favorite's photo ALWAYS shows
  // on the activity card / share card — no exceptions.
  const [foodItemPhotos, setFoodItemPhotos] = useState<Record<string, string>>({});
  // Macro goals & daily tracking
  const [macroGoals, setMacroGoals] = useState<NutritionGoals | null>(null);
  const [dailyTotals, setDailyTotals] = useState<DailyTotals | null>(null);
  const [goalsLoaded, setGoalsLoaded] = useState(false);
  const [showGoalsEditor, setShowGoalsEditor] = useState(false);
  const [editGoals, setEditGoals] = useState<NutritionGoals>({ calories: 2500, protein: 180, carbs: 250, fat: 70, water_oz: 100 });

  // Wellness state — supports multiple activities at once. Each entry in
  // `wellnessActivities` becomes its own activity_logs row on save, all
  // sharing the same logged_at + is_public + notes + photo. Sleep + Fasting
  // are handled as special-case dedicated activities (see below) since they
  // have richer data (hours+quality+bedtime / fasting hours).
  type WellnessEntry = { id: string; type: string; duration: string };
  // Start blank instead of defaulting to "Meditation" — forces user to pick
  // an activity instead of accidentally saving the default. The empty string
  // renders the placeholder option in the select; save handler validates
  // that every row has a real type before submitting.
  const [wellnessActivities, setWellnessActivities] = useState<WellnessEntry[]>([]);
  // Boxed flow: which category page is open (null = the four category boxes,
  // "extras" = photo / tag a friend / notes).
  const [wlSection, setWlSection] = useState<null | WlCat | "extras">(null);
  const [wlCustom, setWlCustom] = useState("");
  // How often you've logged each wellness type — most-logged go first.
  const [wlCounts, setWlCounts] = useState<Record<string, number>>({});
  const [wellnessTaggedUsers, setWellnessTaggedUsers] = useState<TaggedUser[]>([]);
  const [wellnessNotes, setWellnessNotes] = useState("");
  const [wellnessPhotoUrl, setWellnessPhotoUrl] = useState<string | null>(null);
  // Extended wellness tracking fields — only relevant when a Sleep or
  // Fasting entry is in the activities list. Sleep/Fasting can each only
  // appear ONCE per save (enforced in UI).
  const [sleepHours, setSleepHours] = useState("");
  const [sleepQuality, setSleepQuality] = useState<number | null>(null);
  const [sleepBedtime, setSleepBedtime] = useState("");
  const [sleepWakeTime, setSleepWakeTime] = useState("");
  const [steps, setSteps] = useState("");
  const [hrv, setHrv] = useState("");
  const [restingHR, setRestingHR] = useState("");
  const [fastingHours, setFastingHours] = useState("");

  // Convenience derived flags — used by the UI to know whether to render
  // the Sleep and Fasting detail panels.
  const hasSleep = wellnessActivities.some(a => a.type === 'Sleep');
  const hasFasting = wellnessActivities.some(a => a.type === 'Fasting');

  useEffect(() => {
    if (!user?.id || logTab !== "wellness") return;
    let alive = true;
    supabase.from("activity_logs").select("wellness_type").eq("user_id", user.id).eq("log_type", "wellness")
      .order("logged_at", { ascending: false }).limit(1000)
      .then(({ data }) => {
        if (!alive) return;
        const m: Record<string, number> = {};
        (data || []).forEach((r: any) => { const k = String(r.wellness_type || "").toLowerCase().trim(); if (k) m[k] = (m[k] || 0) + 1; });
        setWlCounts(m);
      });
    return () => { alive = false; };
  }, [user?.id, logTab]);
  const wlCount = (t: string) => wlCounts[t.toLowerCase()] || 0;
  const toggleWellness = (t: string) => {
    setWellnessActivities(prev => prev.some(a => a.type.toLowerCase() === t.toLowerCase())
      ? prev.filter(a => a.type.toLowerCase() !== t.toLowerCase())
      : [...prev, { id: `w-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type: t, duration: "" }]);
  };

  // Feed state
  const [feedPhoto, setFeedPhoto] = useState<string | null>(null);
  const [feedPhotos, setFeedPhotos] = useState<string[]>([]); // carousel data URLs
  const [feedPhotoTypes, setFeedPhotoTypes] = useState<('image' | 'video')[]>([]); // parallel to feedPhotos
  // FIT-69: posts show in a fixed 4:5 frame. Drag a photo up/down in the
  // preview to choose what part shows; saved as posts.media_positions
  // (0 = top, 50 = center, 100 = bottom). Keyed by the photo itself.
  const [feedPhotoPos, setFeedPhotoPos] = useState<Record<string, number>>({});
  const photoDragRef = useRef<{ y: number; start: number; h: number; key: string } | null>(null);
  const [carouselIdx, setCarouselIdx] = useState(0);
  const [mediaError, setMediaError] = useState<string | null>(null);

  // Vercel request body cap is 4.5MB on Hobby — but videos use direct-to-Supabase
  // upload (uploadPhotoDirect), so the practical cap here is the Supabase Storage
  // limit. Free tier defaults to 50MB per file. Tune higher if you raise it in the
  // bucket settings.
  const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

  // Reads a list of files into the carousel: builds data URL + tags type. Rejects oversize.
  function ingestMediaFiles(files: File[]) {
    setMediaError(null);
    files.forEach(f => {
      const isVid = f.type.startsWith('video/');
      const isImg = f.type.startsWith('image/');
      if (!isVid && !isImg) {
        setMediaError(`Unsupported file type: ${f.name}`);
        return;
      }
      // Size check only enforced on videos — images get re-encoded smaller via compressImage.
      if (isVid && f.size > MAX_VIDEO_BYTES) {
        setMediaError(`Video too large (${(f.size / 1024 / 1024).toFixed(1)}MB). Max 50MB. Trim it down or use a shorter clip.`);
        return;
      }
      const r = new FileReader();
      r.onload = ev => {
        setFeedPhotos(p => [...p, ev.target!.result as string]);
        setFeedPhotoTypes(t => [...t, isVid ? 'video' : 'image']);
      };
      r.readAsDataURL(f);
    });
  }
  const [caption, setCaption] = useState("");
  const [tagPeople, setTagPeople] = useState("");
  // Structured tag arrays — TagPicker writes here, save flow reads from here.
  // Two separate lists because Share-to-Feed and Log-Activity are different
  // surfaces and a user might tag different friends in each.
  const [feedTaggedUsers, setFeedTaggedUsers] = useState<TaggedUser[]>([]);
  const [workoutTaggedUsers, setWorkoutTaggedUsers] = useState<TaggedUser[]>([]);
  // Businesses tagged in this log (gym, restaurant, studio, etc.). Flows into
  // the post's tagged_user_ids so it surfaces on the business's Community tab.
  const [taggedBusinesses, setTaggedBusinesses] = useState<TaggedUser[]>([]);
  const [location, setLocation] = useState("");
  // Mapbox-powered location pick — replaces the bare text input. The basic
  // `location` string above is kept as a fallback (gets the picked place's
  // name) so the existing save flow that writes posts.location still works
  // without schema changes.
  const [pickedLocation, setPickedLocation] = useState<PickedLocation | null>(null);
  const [postType, setPostType] = useState<PostType>("Workout");

  function loadPhoto(e: React.ChangeEvent<HTMLInputElement>, set: (s: string) => void) {
    const f = e.target.files?.[0]; if (!f) return;
    const r = new FileReader(); r.onload = ev => set(ev.target!.result as string); r.readAsDataURL(f); e.target.value = "";
  }

  async function ensureProfile() {
    if (!user) return false;
    const { data } = await supabase.from('users').select('id').eq('id', user.id).single();
    if (!data) {
      const email = user.email || '';
      const fallback = email.split('@')[0] || 'user';
      const { error } = await supabase.from('users').insert({
        id: user.id,
        username: (user.user_metadata?.username || fallback).toLowerCase().replace(/[^a-z0-9_]/g, ''),
        full_name: user.user_metadata?.full_name || fallback,
      });
      if (error) return false;
    }
    return true;
  }

  // Fetch previous session data for an exercise name
  const fetchPrevSession = useCallback(async (exerciseName: string) => {
    if (!user || !exerciseName || prevSessions[exerciseName] !== undefined) return;
    // Mark as loading (null = checked, no data)
    setPrevSessions(ps => ({ ...ps, [exerciseName]: null }));
    try {
      const { data } = await supabase
        .from('activity_logs')
        .select('exercises, logged_at')
        .eq('user_id', user.id)
        .eq('log_type', 'workout')
        .not('exercises', 'is', null)
        .order('logged_at', { ascending: false })
        .limit(20);
      if (!data) return;
      // Find most recent log that has this exercise
      for (const log of data) {
        const exArray: any[] = log.exercises || [];
        const match = exArray.find((e: any) =>
          (e.name || '').toLowerCase() === exerciseName.toLowerCase()
        );
        if (match) {
          const sets: PrevSet[] = [];
          if (match.weights && Array.isArray(match.weights) && match.weights.length > 0) {
            match.weights.forEach((w: string, idx: number) => {
              sets.push({ weight: w || match.weight || '', reps: match.reps || '' });
            });
          } else {
            const numSets = parseInt(match.sets) || 1;
            for (let i = 0; i < numSets; i++) {
              sets.push({ weight: match.weight || '', reps: match.reps || '' });
            }
          }
          const dateStr = new Date(log.logged_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
          setPrevSessions(ps => ({ ...ps, [exerciseName]: { date: dateStr, sets } }));
          return;
        }
      }
    } catch {}
  }, [user, prevSessions]);

  // Load the user's exercise history once (distinct exercises with their most
  // recent set data) so search can suggest them and autofill on tap.
  useEffect(() => {
    if (!user) return;
    let alive = true;
    (async () => {
      const { data } = await supabase
        .from('activity_logs')
        .select('exercises, logged_at')
        .eq('user_id', user.id)
        .eq('log_type', 'workout')
        .not('exercises', 'is', null)
        .order('logged_at', { ascending: false })
        .limit(50);
      if (!data || !alive) return;
      const map: Record<string, { name: string; sets: string; weights: string[]; repsArr: string[]; weight: string; reps: string; bodyweight?: boolean }> = {};
      for (const log of data) {
        const exArray: any[] = log.exercises || [];
        for (const e of exArray) {
          const nm = (e?.name || '').trim();
          if (!nm) continue;
          const key = nm.toLowerCase();
          if (map[key]) continue; // first hit = most recent (logs are desc)
          const weights = Array.isArray(e.weights) ? e.weights.map((w: any) => String(w ?? '')) : [];
          const repsArr = Array.isArray(e.repsArr) ? e.repsArr.map((r: any) => String(r ?? '')) : [];
          map[key] = {
            name: nm,
            sets: String(e.sets ?? (weights.length || 1)),
            weights,
            repsArr,
            weight: String(e.weight ?? (weights[0] ?? '')),
            reps: String(e.reps ?? (repsArr[0] ?? '')),
            bodyweight: !!e.bodyweight,
          };
        }
      }
      if (alive) setExerciseHistory(map);
    })();
    return () => { alive = false; };
  }, [user]);

  // One-tap autofill: when a suggestion is picked, drop in that exercise's last
  // sets/reps/weight so the user only edits what changed.
  const applyExerciseHistory = (i: number, name: string) => {
    const h = exerciseHistory[name.trim().toLowerCase()];
    setExercises(exs => exs.map((x, j) => {
      if (j !== i) return x;
      if (!h) return { ...x, name };
      const setCount = parseInt(h.sets) || (h.weights.length || 1);
      const weights = h.weights.length > 0 ? h.weights : Array(setCount).fill(h.weight || '');
      const repsArr = h.repsArr.length > 0 ? h.repsArr : Array(setCount).fill(h.reps || '');
      return {
        ...x,
        name,
        sets: String(setCount),
        weights,
        repsArr,
        weight: weights[0] || h.weight || '',
        reps: repsArr[0] || h.reps || '',
        bodyweight: h.bodyweight,
      };
    }));
  };

  // -- Import a training day from the AI Plan ------------------------------
  // Pulls a TrainingDay's exercises into the form. Sets all sets to the
  // AI's suggestion, reps too. Weight is left blank — the AI doesn't know
  // the user's weight, so the user fills that in based on what they
  // actually lifted. Per-set weights array is initialized to empty strings
  // matching the planned set count.
  const importPlanDay = useCallback((day: any) => {
    if (!day || !Array.isArray(day.exercises)) return;
    const newExercises: Exercise[] = day.exercises.map((ex: any) => {
      const sets = String(ex.sets || 3);
      const setCount = parseInt(sets) || 3;
      // For "8-12" style rep ranges, take the lower bound as the starting
      // value so users can edit up if they hit the higher end.
      const repsRaw: string = String(ex.reps || "10");
      const repStart = repsRaw.includes("-") ? repsRaw.split("-")[0].trim() : repsRaw;
      // AI Coach plans include a working weight ("70 lb"); older plans don't.
      const w = String(ex.weight || "").match(/[\d.]+/)?.[0] || "";
      return {
        name: ex.name || "",
        sets,
        reps: repStart,
        weight: w,
        weights: Array(setCount).fill(w),
        // Seed all sets with the AI's suggested rep target.
        repsArr: Array(setCount).fill(repStart),
        notes: ex.notes || "",
      };
    });
    setExercises(newExercises);
    setIncludeLifting(true);
    setIncludeCardio(false);
    setWoCategory("lifting");
    if (!woType) setWoType(day.label || day.focus || "AI Plan Workout");
    setLoadedPlanLabel(day.label || `Day ${day.dayNum}`);
    setShowPlanPicker(false);
  }, [woType]);

  // AI Coach chat changed today's workout mid-session (FIT-88): keep what's
  // already logged, add new / swapped exercises, drop skipped ones that have
  // nothing logged yet.
  const applyCoachExercises = useCallback((list: any[]) => {
    const key = (n: string) => String(n || "").trim().toLowerCase();
    setExercises(prev => {
      const wanted = new Set(list.map(e => key(e.name)));
      // "Has data" = the user changed a set from what the plan pre-filled.
      const hasData = (x: any) => (Array.isArray(x.weights) && x.weights.some((v: string) => v !== x.weights[0])) || (Array.isArray(x.repsArr) && x.repsArr.some((r: string) => r !== x.reps));
      const kept = prev.filter(x => wanted.has(key(x.name)) || hasData(x));
      const have = new Set(kept.map(x => key(x.name)));
      const added = list.filter(e => !have.has(key(e.name))).map((ex: any) => {
        const setCount = parseInt(String(ex.sets)) || 3;
        const repStart = String(ex.reps || "10").split("-")[0].trim();
        const w = String(ex.weight || "").match(/[\d.]+/)?.[0] || "";
        return { name: ex.name || "", sets: String(setCount), reps: repStart, weight: w, weights: Array(setCount).fill(w), repsArr: Array(setCount).fill(repStart), notes: ex.notes || "" } as Exercise;
      });
      return [...kept, ...added];
    });
  }, []);

  // -- Fetch templates on first open ----------------------------------------
  const fetchTemplates = useCallback(async () => {
    if (!user || templatesLoaded) return;
    setTemplatesLoaded(true);
    try {
      const { data } = await supabase
        .from('workout_templates')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });
      if (data) setTemplates(data as WorkoutTemplate[]);
    } catch {}
  }, [user, templatesLoaded]);

  // -- Fetch today's workout log (for resume banner) -----------------------
  const fetchTodayWorkout = useCallback(async () => {
    if (!user || todayLog !== null) return;
    try {
      const today = new Date();
      const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
      const end   = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString();
      const { data } = await supabase
        .from('activity_logs')
        .select('id, workout_category, workout_type, exercises, workout_duration_min, notes, cardio')
        .eq('user_id', user.id)
        .eq('log_type', 'workout')
        .gte('logged_at', start)
        .lt('logged_at', end)
        .order('logged_at', { ascending: false })
        .limit(1)
        .single();
      if (data) setTodayLog({ id: data.id, type: data.workout_type || 'Workout' });
    } catch {}
  }, [user, todayLog]);

  // Resume today's workout · pre-loads all existing data into the form
  async function resumeTodayWorkout(logId?: string) {
    const id = logId || todayLog?.id;
    if (!user || !id) return;
    try {
      const { data } = await supabase
        .from('activity_logs')
        .select('id, workout_category, workout_type, exercises, workout_duration_min, notes, cardio, logged_at')
        .eq('id', id)
        .single();
      if (!data) return;
      setTodayLogId(data.id);
      // Keep the workout on its ORIGINAL date/time when it's re-saved
      // (otherwise adding to yesterday's workout would move it to now).
      if ((data as any).logged_at) {
        const d = new Date((data as any).logged_at);
        const p2 = (n: number) => String(n).padStart(2, '0');
        setWoDate(`${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`);
        setWoTime(`${p2(d.getHours())}:${p2(d.getMinutes())}`);
      }
      setWoCategory(data.workout_category || 'lifting');
      setWoType(data.workout_type || '');
      // Route the stored duration into the correct field. For "other type"
      // categories (sports/HIIT/yoga/etc.) the duration belongs in
      // otherTypeDuration; for cardio/lifting it goes in woDuration.
      const isOtherCat = !["running","walking","biking","swimming","rowing","lifting"].includes(data.workout_category || 'lifting');
      const [durMin, durSec] = splitMinSec(data.workout_duration_min);
      if (isOtherCat) {
        setOtherTypeDuration(durMin); setOtherTypeDurationSec(durSec);
        setWoDuration(''); setWoDurationSec('');
      } else {
        setWoDuration(durMin); setWoDurationSec(durSec);
        setOtherTypeDuration(''); setOtherTypeDurationSec('');
      }
      setWoNotes(data.notes || '');
      // If the stored cardio array has a distance, restore it into the new single-distance field
      const firstCardio = Array.isArray(data.cardio) ? data.cardio[0] : null;
      if (firstCardio && (firstCardio.miles || firstCardio.distance)) {
        setWoDistance(String(firstCardio.miles ?? firstCardio.distance ?? ''));
      }
      // Restore exercises with per-set weights AND per-set reps. Legacy
      // logs only have a single `reps` value — fan it out to fill repsArr
      // so the UI shows it across all sets.
      const exs: Exercise[] = (data.exercises || []).map((ex: any) => {
        // Restore ab/finisher circuits as circuit entries so they edit with the
        // compact name+minutes UI rather than the sets/reps grid.
        if (ex.isCircuit) {
          return {
            name: ex.name || 'Ab circuit',
            sets: '', reps: '', weight: '', weights: [], repsArr: [],
            isCircuit: true,
            circuitMinutes: ex.circuitMinutes != null ? String(ex.circuitMinutes) : '',
            circuitMoves: Array.isArray(ex.circuitMoves) ? ex.circuitMoves.map((m: any) => String(m)) : [],
            group: ex.group || 'abs',
            at: ex.at || undefined, last: ex.last || undefined,
          };
        }
        const setCount = parseInt(String(ex.sets)) || 3;
        return {
          name: ex.name || '',
          sets: String(ex.sets || 3),
          reps: String(ex.reps || 10),
          weight: ex.weight || '',
          weights: Array.isArray(ex.weights) && ex.weights.length > 0
            ? ex.weights
            : Array(setCount).fill(ex.weight || ''),
          repsArr: Array.isArray(ex.repsArr) && ex.repsArr.length > 0
            ? ex.repsArr
            : Array(setCount).fill(String(ex.reps || '')),
          notes: ex.notes || '',
          bodyweight: !!ex.bodyweight,
          timed: !!ex.timed,
          group: ex.group || undefined,
          at: ex.at || undefined, last: ex.last || undefined,
        };
      });
      setExercises(exs);
      // If the saved time was the auto-tracked one, keep auto-tracking (so
      // lifts added later extend it) instead of freezing it as a typed time.
      {
        const at = exs.map(e => e.at).filter(Boolean).map(x => Date.parse(x as string));
        const last = exs.map(e => e.last || e.at).filter(Boolean).map(x => Date.parse(x as string));
        const d: any = data;
        const noCardio = !(Array.isArray(d.cardio) && d.cardio.length);
        if (at.length && noCardio && d.workout_duration_min != null &&
            Math.abs((Math.max(...last) - Math.min(...at)) / 60000 - Number(d.workout_duration_min)) <= 1.5) {
          setWoDuration(''); setWoDurationSec('');
        }
      }
      // Restore cardio into the `cardios` array (one CardioForm per entry).
      const restoreCardios = (rows: any[]): CardioEntry[] => rows.map((c: any) => {
        const [cMin, cSec] = splitMinSec(c.duration);
        return {
          type: c.type || "running",
          runType: c.run_type || "outdoor",
          durMin: cMin, durSec: cSec,
          distance: c.distance ? String(c.distance) : (c.miles ? String(c.miles) : ""),
          note: c.note || "",
          useSwimPool: c.pool_length != null,
          poolLength: c.pool_length != null ? String(c.pool_length) : "",
          poolUnit: (c.pool_unit as "ft" | "m" | "yd") || "yd",
          laps: c.laps != null ? String(c.laps) : "",
          resistance: c.resistance || "moderate",
          incline: c.incline != null ? String(c.incline) : "",
        };
      });
      if (data.cardio && data.cardio.length > 0) {
        setCardioType(data.cardio[0].type || '');
        setCardioDuration(data.cardio[0].duration || '');
        setCardioDistance(data.cardio[0].distance || '');
        setCardios(restoreCardios(data.cardio));
      }
      // Restore toggle state for combined workouts.
      const hasCardio = !!(data.cardio && data.cardio.length > 0 && data.cardio.some((c: any) => c.duration || c.distance || c.miles));
      const hasExercises = exs.length > 0;
      const cardioCats = ["running","walking","biking","swimming","rowing"];
      if (cardioCats.includes(data.workout_category) && !hasExercises) {
        setIncludeCardio(true);
        setIncludeLifting(false);
        // Legacy single-mode log with no cardio[] array — synthesize one entry
        // from the workout category + duration so it shows in the form.
        if (!hasCardio) {
          const [cMin, cSec] = splitMinSec(data.workout_duration_min);
          setCardios([{
            ...newCardioEntry(),
            type: data.workout_category,
            durMin: cMin, durSec: cSec,
            distance: firstCardio ? String(firstCardio.miles ?? firstCardio.distance ?? "") : "",
            note: firstCardio?.note || "",
            runType: (data.workout_category === "running" && firstCardio?.run_type) ? firstCardio.run_type : "outdoor",
          }]);
        }
      } else if (hasCardio && hasExercises) {
        // Combined workout — both blocks active (cardios already set above).
        setIncludeCardio(true);
        setIncludeLifting(true);
      } else if (hasExercises) {
        setIncludeCardio(false);
        setIncludeLifting(true);
      }
      setLogTab('workout');
    } catch {}
  }

  // Box UX: the Cardio / Lifting "toggles" now just reflect what's filled in.
  useEffect(() => {
    const isOther = !["running","walking","biking","swimming","rowing","lifting"].includes(woCategory);
    const cardioHas = cardios.some(c => c.durMin || c.durSec || c.distance || c.laps);
    setIncludeCardio(!isOther && cardioHas);
    setIncludeLifting(exercises.length > 0 || !!(woDuration || woDurationSec));
  }, [exercises, cardios, woCategory, woDuration, woDurationSec]);

  useEffect(() => {
    if (user) fetchTodayWorkout();
  }, [user, fetchTodayWorkout]);

  // ── Auto-open builder when arriving via /post?openBuilder=1 ──────────
  // The profile page's "+ New" button on the Templates card routes
  // here with this flag so the user lands directly in the Build
  // Template modal instead of having to scroll + tap. Cleared from the
  // URL after open so a refresh doesn't re-open the modal.
  useEffect(() => {
    if (!user) return;
    if (typeof window === "undefined") return;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("openBuilder") === "1") {
        setBuilderInitialDay1(undefined);
        setBuilderOpen(true);
        // Strip the flag from the URL without reloading
        params.delete("openBuilder");
        const newQs = params.toString();
        const newUrl = window.location.pathname + (newQs ? `?${newQs}` : "");
        window.history.replaceState({}, "", newUrl);
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // ── Template hand-off from profile pages ──────────────────────────────
  // When TemplateGallery's "Use this day →" routes the user here, it
  // stashes { templateId, dayIndex } in sessionStorage and bounces to
  // /post?useTemplate=1. We pull it on mount (once user is loaded so
  // the row's ownership/RLS check passes), fetch the row, and call
  // loadTemplate with the chosen day. Wrapped in a try so a malformed
  // payload doesn't crash the post page — worst case the user lands
  // on an empty workout form.
  useEffect(() => {
    if (!user) return;
    let raw: string | null = null;
    try { raw = sessionStorage.getItem("__template_pick"); } catch { return; }
    if (!raw) return;
    try { sessionStorage.removeItem("__template_pick"); } catch {}
    let pick: { templateId?: string; dayIndex?: number } = {};
    try { pick = JSON.parse(raw); } catch { return; }
    if (!pick.templateId) return;
    (async () => {
      const { data } = await supabase
        .from('workout_templates')
        .select('*')
        .eq('id', pick.templateId!)
        .maybeSingle();
      if (data) { loadTemplate(data as WorkoutTemplate, pick.dayIndex ?? 0); setMainMode('log'); setLogTab('workout'); setFunnel('form'); setWoSection('lifting'); }
    })();
    // We intentionally only run this on mount — re-running would re-load
    // the template if the user navigates within the page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // ── AI Plan hand-off (FIT-83) ─────────────────────────────────────────
  // "Use this workout → Log it" on the AI Plan page stashes that day here.
  // Open the workout form with exactly those exercises, ready to edit.
  useEffect(() => {
    let raw: string | null = null;
    try { raw = sessionStorage.getItem("__ai_plan_day"); } catch { return; }
    if (!raw) return;
    try { sessionStorage.removeItem("__ai_plan_day"); } catch {}
    let day: any = null;
    try { day = JSON.parse(raw); } catch { return; }
    if (!day || !Array.isArray(day.exercises)) return;
    importPlanDay(day);
    setMainMode('log'); setLogTab('workout'); setFunnel('form'); setWoSection('lifting');
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load the user's saved supplement favorites (and re-load after saving one).
  useEffect(() => {
    if (!user) return;
    let alive = true;
    fetchSavedSupplements(user.id).then(favs => { if (alive) setSuppFavorites(favs); });
    return () => { alive = false; };
  }, [user, suppFavRefresh]);

  // -- Fetch macro goals + today's nutrition totals --------------------------
  const fetchMacroGoalsAndTotals = useCallback(async () => {
    if (!user || goalsLoaded) return;
    setGoalsLoaded(true);
    try {
      // Fetch user's nutrition goals
      const { data: userData } = await supabase
        .from('users')
        .select('nutrition_goals')
        .eq('id', user.id)
        .single();
      if (userData?.nutrition_goals) {
        setMacroGoals(userData.nutrition_goals as NutritionGoals);
        setEditGoals(userData.nutrition_goals as NutritionGoals);
      }
      // Fetch today's nutrition logs for progress bars
      const today = new Date();
      const start = new Date(today.getFullYear(), today.getMonth(), today.getDate()).toISOString();
      const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).toISOString();
      const { data: todayNut } = await supabase
        .from('activity_logs')
        .select('calories_total, protein_g, carbs_g, fat_g, water_oz')
        .eq('user_id', user.id)
        .eq('log_type', 'nutrition')
        .gte('logged_at', start)
        .lt('logged_at', end);
      if (todayNut && todayNut.length > 0) {
        const totals = todayNut.reduce((acc, log) => ({
          calories: acc.calories + (log.calories_total || 0),
          protein: acc.protein + (log.protein_g || 0),
          carbs: acc.carbs + (log.carbs_g || 0),
          fat: acc.fat + (log.fat_g || 0),
          water_oz: acc.water_oz + (log.water_oz || 0),
        }), { calories: 0, protein: 0, carbs: 0, fat: 0, water_oz: 0 });
        setDailyTotals(totals);
      }
    } catch {}
  }, [user, goalsLoaded]);

  async function saveMacroGoals() {
    if (!user) return;
    try {
      await supabase.from('users').update({ nutrition_goals: editGoals }).eq('id', user.id);
      setMacroGoals(editGoals);
      setShowGoalsEditor(false);
    } catch {}
  }

  // Load template into workout form
  // Loads a template's exercises into the workout form. For V2 multi-
  // day templates, dayIndex picks which day to import (0-based). Falls
  // back to legacy single-day shape (`exercises`) when `days` isn't
  // populated. Also fires the use_count RPC so popular templates rise
  // to the top of the gallery.
  function loadTemplate(tpl: WorkoutTemplate, dayIndex?: number) {
    // Resolve which exercises to load. Multi-day templates have `days`;
    // legacy templates only have `exercises`. The picker on the gallery
    // passes a dayIndex; the legacy dropdown calls without one and
    // gets day 0.
    const days = Array.isArray(tpl.days) ? tpl.days : [];
    const targetDay = days.length > 0 ? days[dayIndex ?? 0] : null;
    const exList: Exercise[] = (targetDay ? targetDay.exercises : tpl.exercises) as Exercise[];
    setExercises((exList || []).map(ex => {
      const setCount = parseInt(ex.sets) || 3;
      return {
        ...ex,
        weights: ex.weights && ex.weights.length > 0
          ? ex.weights
          : Array(setCount).fill(ex.weight || ''),
        repsArr: ex.repsArr && ex.repsArr.length > 0
          ? ex.repsArr
          : Array(setCount).fill(String(ex.reps || '')),
      };
    }));
    // If the day has a label, surface it as the workout type so the
    // user sees "Push Day" instead of a blank field. Only when the
    // current type is empty — don't clobber a user's typed value.
    if (targetDay?.day_name && !woType) setWoType(targetDay.day_name);
    setIncludeLifting(true);
    setWoCategory("lifting");
    setLoadedPlanLabel(targetDay?.day_name || tpl.name);
    setTemplateDropdownOpen(false);
    // Fire-and-forget — incrementing use_count is non-essential. The
    // RPC was created in migration-template-builder.sql.
    try {
      (supabase as any).rpc('increment_template_use_count', { tpl_id: tpl.id }).catch(() => {});
    } catch {}
  }

  // Save current workout as template
  async function saveTemplate() {
    if (!user || !templateName.trim() || exercises.length === 0) return;
    setTemplateSaving(true);
    try {
      const { data } = await supabase.from('workout_templates').insert({
        user_id: user.id,
        name: templateName.trim(),
        exercises: exercises.map(ex => ({
          name: ex.name,
          sets: ex.sets,
          reps: ex.reps,
          timed: ex.timed || false,
          weight: (ex.weights || [])[0] || ex.weight || '',
          weights: ex.weights || [],
          repsArr: ex.repsArr || [],
          notes: ex.notes || undefined,
          bodyweight: ex.bodyweight || false,
        })),
      }).select().single();
      if (data) {
        setTemplates(t => [data as WorkoutTemplate, ...t]);
        setShowSaveTemplate(false);
        setTemplateName('');
      }
    } catch {}
    setTemplateSaving(false);
  }

  async function deleteTemplate(id: string) {
    await supabase.from('workout_templates').delete().eq('id', id).eq('user_id', user!.id);
    setTemplates(t => t.filter(x => x.id !== id));
  }

  // -- PR Detection · run after saving workout -------------------------------
  async function detectPRs(userId: string, savedExercises: Exercise[]): Promise<PRResult[]> {
    if (!savedExercises || savedExercises.length === 0) return [];
    // Pre-compute the best (weight × reps) volume for each exercise in this
    // submission.
    const submitted: { name: string; bestWeight: number; reps: number; volume: number }[] = [];
    for (const ex of savedExercises) {
      if (!ex.name) continue;
      const reps = parseFloat(ex.reps) || 0;
      const weights = ex.weights && ex.weights.length > 0 ? ex.weights : [ex.weight || ''];
      let bestWeight = 0;
      for (const w of weights) {
        const wNum = parseFloat(w) || 0;
        if (wNum > bestWeight) bestWeight = wNum;
      }
      if (bestWeight <= 0 || reps <= 0) continue;
      submitted.push({ name: ex.name, bestWeight, reps, volume: bestWeight * reps });
    }
    if (submitted.length === 0) return [];

    // ONE query for every exercise's existing records (was previously a
    // separate round-trip per exercise — the main reason saves dragged on a
    // slow DB). Ordered by volume desc so the first row we see per exercise is
    // its current best.
    const names = Array.from(new Set(submitted.map(s => s.name)));
    const { data: existingRows } = await supabase
      .from('personal_records')
      .select('exercise_name, volume, weight, reps')
      .eq('user_id', userId)
      .in('exercise_name', names)
      .order('volume', { ascending: false });
    const bestByName = new Map<string, any>();
    for (const r of existingRows || []) {
      if (!bestByName.has((r as any).exercise_name)) bestByName.set((r as any).exercise_name, r);
    }

    const prs: PRResult[] = [];
    const toInsert: any[] = [];
    const nowIso = new Date().toISOString();
    for (const s of submitted) {
      const existing = bestByName.get(s.name);
      const existingVolume = existing?.volume || 0;
      if (s.volume > existingVolume) {
        toInsert.push({
          user_id: userId,
          exercise_name: s.name,
          weight: s.bestWeight,
          reps: s.reps,
          volume: s.volume,
          logged_at: nowIso,
        });
        prs.push({
          exercise: s.name,
          weight: s.bestWeight,
          reps: s.reps,
          isNew: !existing,
          previousWeight: existing ? (existing as any).weight : undefined,
          previousReps: existing ? (existing as any).reps : undefined,
        });
        // Treat as the new best within this submission so a repeated lift in
        // the same workout doesn't double-count.
        bestByName.set(s.name, { volume: s.volume, weight: s.bestWeight, reps: s.reps });
      }
    }
    // ONE batch insert for all new PRs (was an insert per PR).
    if (toInsert.length > 0) {
      await supabase.from('personal_records').insert(toInsert);
    }
    return prs;
  }

  async function handleSave() {
    if (!user) {
      setSaveError("You must be logged in. Please refresh and sign in again.");
      return;
    }
    if (submittingRef.current || loading || saved) return;
    if (mainMode === "log" && logTab === "nutrition") {
      if (nutSection === "supplements" && supplements.length === 0) { setSaveError(suppName.trim() ? "Tap “+ Add” to add the supplement first." : "Add at least one supplement."); return; }
      if (nutSection === "meals" && !foodItems.some(f => f.name.trim()) && !mealPhotos[mealType] && !nutNotes.trim()) { setSaveError("Add what you ate — a food, a photo, or a note."); return; }
    }
    submittingRef.current = true;
    setLoading(true);
    setSaveError(null);

    // Best-effort profile creation · never block the save
    await ensureProfile().catch(() => {});

    // Build logged_at — combine optional date + time fields.
    //   woDate empty + woTime empty → "now"
    //   woDate set + woTime empty → that date at noon (so it doesn't drift to
    //     midnight which can flip days in some timezones)
    //   woDate empty + woTime set → today at that time
    //   woDate set + woTime set → that date at that time
    // Date is validated to be within the last 3 calendar days client-side AND
    // re-validated here as a safety net (a malformed date silently falls back
    // to "now").
    let loggedAtIso = new Date().toISOString();
    if (logTab === 'workout') {
      let baseDate = new Date();
      let dateValid = true;

      if (woDate && /^\d{4}-\d{2}-\d{2}$/.test(woDate)) {
        // Build the date in local timezone (avoid the UTC drift of new Date("YYYY-MM-DD"))
        const [y, m, d] = woDate.split('-').map(Number);
        const candidate = new Date(y, m - 1, d, 12, 0, 0, 0); // noon as default
        // Confirm it's within the allowed 3-day window (today + 3 prior days)
        const today = new Date(); today.setHours(0,0,0,0);
        const minDate = new Date(today); minDate.setDate(today.getDate() - 3);
        if (candidate >= minDate && candidate <= new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59)) {
          baseDate = candidate;
        } else {
          dateValid = false;
        }
      }

      if (dateValid && woTime && /^\d{2}:\d{2}$/.test(woTime)) {
        const [hh, mm] = woTime.split(':').map(Number);
        baseDate.setHours(hh, mm, 0, 0);
      }

      // Only override "now" if at least one field was provided AND valid
      if (dateValid && (woDate || woTime)) {
        loggedAtIso = baseDate.toISOString();
      }
    }
    const base = { user_id: user.id, is_public: !isPrivate, logged_at: loggedAtIso };
    let error: any = null;
    // Track the IDs of every log we successfully insert so we can fire
    // `update_goals_from_log` for each after save. Without this, a workout
    // logged from /post would never bump the user's "Run 15 miles" type
    // goal — only goals updated via profile-page edits would tick.
    const savedLogIds: string[] = [];

    try {
      if (logTab === 'workout') {
        // Upload workout photo if present
        let woPhotoUrl: string | null = null;
        if (woPhoto) {
          woPhotoUrl = await uploadPhoto(await compressImage(woPhoto), 'activity', `${user.id}/workout-${Date.now()}.jpg`);
          // Don't silently save the workout without the photo the user added.
          if (!woPhotoUrl) throw new Error("Your photo didn't upload. Tap Save again, or remove the photo to save without it.");
        }
        // Normalize exercises: ensure weights array is stored
        // and per-set reps (repsArr) is persisted alongside per-set weights.
        // The legacy `reps` field is kept set to repsArr[0] so older code paths
        // (PR detection, badge engines, exports) still see a meaningful value.
        // Skip blank rows (an "+ Add Exercise" the user never filled in).
        const normalizedExercises = exercises.filter(ex => ex.isCircuit || (ex.name || '').trim()).map(ex => {
          // Ab/finisher circuit: store as a circuit entry (name + minutes +
          // optional moves) rather than forcing it into the sets/reps/weight
          // shape. Display code checks `isCircuit` to render it as one block.
          if (ex.isCircuit) {
            const moves = (ex.circuitMoves || []).map(m => String(m).trim()).filter(Boolean);
            return {
              name: ex.name || 'Ab circuit',
              isCircuit: true,
              circuitMinutes: ex.circuitMinutes || '',
              circuitMoves: moves,
              group: exGroup(ex),
              ...(ex.at ? { at: ex.at, last: ex.last || ex.at } : {}),
              // Keep these so older readers that expect them don't choke.
              sets: '', reps: '', weight: '', weights: [], repsArr: [],
            };
          }
          const setCount = parseInt(String(ex.sets)) || 1;
          const weights = ex.weights && ex.weights.length > 0
            ? ex.weights
            : Array(setCount).fill(ex.weight || '');
          const repsArr = ex.repsArr && ex.repsArr.length > 0
            ? ex.repsArr
            : Array(setCount).fill(ex.reps || '');
          return {
            name: ex.name,
            sets: ex.sets,
            reps: repsArr[0] || ex.reps,
            weight: weights[0] || ex.weight || '',
            weights,
            repsArr,
            notes: ex.notes || undefined,
            bodyweight: ex.bodyweight || false,
            timed: ex.timed || false,
            group: exGroup(ex),
            ...(ex.at ? { at: ex.at, last: ex.last || ex.at } : {}),
          };
        });

        // ── Build the cardio + exercises payload ─────────────────────────
        // The form has two primary-activity modes:
        //   A) Cardio mode (woCategory ∈ running/walking/biking/swimming/rowing/lifting):
        //      uses the includeCardio + includeLifting toggles. User can fill
        //      one or both blocks.
        //   B) "Other type" mode (woCategory ∈ hiit/yoga/pilates/boxing/sports/other):
        //      duration + notes drive the primary log; the user can ALSO
        //      toggle Lifting on to attach exercises in the same entry.
        //
        // The DB columns (workout_category, exercises, cardio) work for both —
        // the only thing that changes is which fields get populated.
        let cardioPayload: any = null;
        let effectiveWoCategory = woCategory;
        let effectiveDuration: number | null = null;

        // Detect "other type" mode (non-cardio, non-lifting primary category)
        const isOtherTypeMode = !["running","walking","biking","swimming","rowing","lifting"].includes(woCategory);

        if (isOtherTypeMode) {
          // Primary activity = sports/HIIT/yoga/etc. The dedicated
          // otherTypeDuration field drives the primary log duration.
          // Then if lifting is also toggled on, woDuration adds to it.
          effectiveDuration = combineMinSec(otherTypeDuration, otherTypeDurationSec);
          // Add lifting duration on top if user typed one in the lifting block
          if (includeLifting && (woDuration || woDurationSec)) {
            const wd = combineMinSec(woDuration, woDurationSec);
            if (wd != null) effectiveDuration = (effectiveDuration || 0) + wd;
          } else if (includeLifting && autoLiftMin) {
            effectiveDuration = (effectiveDuration || 0) + autoLiftMin;
          }
          // woCategory stays as-is (sports/hiit/yoga/etc) — that's the
          // primary classifier. We still allow lifting exercises to
          // be attached via includeLifting (handled below in useExercises).
        } else {
          // Cardio-mode — process toggles
          if (includeCardio) {
            // All cardio entries (each its own full form) → save payload.
            const allCardio = buildCardioPayload();
            cardioPayload = allCardio.length > 0 ? allCardio : null;

            // Sum every cardio entry's minutes into the day total (no rounding,
            // so seconds aren't lost). Covers the whole list, not just one.
            const totalCardioMin = allCardio.reduce((s, e) => s + (Number(e.duration) || 0), 0);
            effectiveDuration = (effectiveDuration || 0) + totalCardioMin;
          }

          // Set workout_category — primary classifier for badges/stats/rivalries.
          // If both blocks active, lifting wins as the primary (most weight bearing).
          // If only cardio, use the FIRST cardio entry's type.
          if (includeLifting) {
            effectiveWoCategory = "lifting";
          } else if (includeCardio) {
            effectiveWoCategory = cardios[0]?.type || "running";
          } else {
            effectiveWoCategory = woCategory;
          }
          // Lifting workouts may also have a duration (user can enter it manually)
          if (woDuration || woDurationSec) {
            const wd = combineMinSec(woDuration, woDurationSec);
            if (wd != null) effectiveDuration = (effectiveDuration || 0) + wd;
          } else if (includeLifting && autoLiftMin) {
            // Nothing typed → use the auto-tracked time (first lift → last lift).
            effectiveDuration = (effectiveDuration || 0) + autoLiftMin;
          }
        }
        // Allow exercises to attach in BOTH cardio-mode (when includeLifting on)
        // and other-type mode (when includeLifting on alongside e.g. sports).
        const useExercises = includeLifting && normalizedExercises.length > 0;

        const workoutPayload = {
          workout_category: effectiveWoCategory,         // standardized — drives stats/badges/rivalries
          workout_type: woType || null,                  // user's name for this workout ("Push Day A")
          // workout_duration_min is an INTEGER column in the DB, but the
          // minutes+seconds inputs produce decimal minutes (e.g. 20:25 → 20.4167).
          // Round to whole minutes for storage to avoid "invalid input syntax
          // for type integer". Per-entry precise durations are preserved on the
          // cardio JSON (entry.duration), so pace math stays exact.
          workout_duration_min: effectiveDuration != null ? Math.round(effectiveDuration) : null,
          exercises: useExercises ? normalizedExercises : null,
          cardio: cardioPayload,
          notes: woNotes || null,
          photo_url: woPhotoUrl,
          source: 'manual',                              // future wearables will set 'fitbit'/'apple-watch'/etc.
        };
        // Always insert a new row — users can log multiple workouts per day.
        // Group goals, rivalries, challenges, and wars all aggregate by COUNT/SUM
        // across the date window, so each insert is tracked independently.
        // tagged_user_ids drives the Workout Partner badge ladder (partners)
        // and the business Community tab (tagged businesses). Both merged.
        const taggedIds = Array.from(new Set([
          ...workoutTaggedUsers.map(u => u.id),
          ...taggedBusinesses.map(b => b.id),
        ]));
        const insertWorkoutRow: any = { ...base, log_type: 'workout', ...workoutPayload };
        // Muscle groups picked on "What are you training today?". When adding
        // onto an existing workout without picking any, keep what it had.
        if (muscleGroups.length > 0) insertWorkoutRow.muscle_groups = muscleGroups;
        if (taggedIds.length > 0) insertWorkoutRow.tagged_user_ids = taggedIds;
        if (woOutdoor) insertWorkoutRow.is_outdoor = true;
        if (woPlaylist) insertWorkoutRow.playlist_url = woPlaylist;
        // Adding to an existing workout without a new photo: keep its old photo.
        if (todayLogId && !woPhotoUrl) delete insertWorkoutRow.photo_url;
        let res;
        if (todayLogId) {
          // Resuming today's workout — UPDATE the existing row instead of
          // creating a second log for the same day. Adds the new exercises/
          // cardio onto the workout the user already posted.
          res = await (supabase as any).from('activity_logs').update(insertWorkoutRow).eq('id', todayLogId).select('id').single();
          if (res.error && /muscle_groups/i.test(res.error.message || '')) {
            delete insertWorkoutRow.muscle_groups;
            res = await (supabase as any).from('activity_logs').update(insertWorkoutRow).eq('id', todayLogId).select('id').single();
          }
          if (res.error && /tagged_user_ids/i.test(res.error.message || '')) {
            delete insertWorkoutRow.tagged_user_ids;
            res = await (supabase as any).from('activity_logs').update(insertWorkoutRow).eq('id', todayLogId).select('id').single();
          }
          if (res.error && /is_outdoor/i.test(res.error.message || '')) {
            delete insertWorkoutRow.is_outdoor;
            res = await (supabase as any).from('activity_logs').update(insertWorkoutRow).eq('id', todayLogId).select('id').single();
          }
          if (res.error && /playlist_url/i.test(res.error.message || '')) {
            delete insertWorkoutRow.playlist_url;
            res = await (supabase as any).from('activity_logs').update(insertWorkoutRow).eq('id', todayLogId).select('id').single();
          }
        } else {
          res = await supabase.from('activity_logs').insert(insertWorkoutRow).select('id').single();
          // Graceful fallback if the migration hasn't been run yet
          if (res.error && /muscle_groups/i.test(res.error.message || '')) {
            delete insertWorkoutRow.muscle_groups;
            res = await supabase.from('activity_logs').insert(insertWorkoutRow).select('id').single();
          }
          if (res.error && /tagged_user_ids/i.test(res.error.message || '')) {
            delete insertWorkoutRow.tagged_user_ids;
            res = await supabase.from('activity_logs').insert(insertWorkoutRow).select('id').single();
          }
          if (res.error && /is_outdoor/i.test(res.error.message || '')) {
            delete insertWorkoutRow.is_outdoor;
            res = await supabase.from('activity_logs').insert(insertWorkoutRow).select('id').single();
          }
          if (res.error && /playlist_url/i.test(res.error.message || '')) {
            delete insertWorkoutRow.playlist_url;
            res = await supabase.from('activity_logs').insert(insertWorkoutRow).select('id').single();
          }
        }
        error = res.error;
        if (!error && res.data?.id) savedLogIds.push(res.data.id);
      } else if (logTab === 'nutrition') {
        // Upload per-meal photos
        const uploadedMealPhotos: Record<string, string> = {};
        // Only this meal's photo (other meals may have unsaved drafts).
        for (const [meal, dataUrl] of Object.entries(mealPhotos).filter(([m]) => nutSection !== "supplements" && m === mealType)) {
          if (dataUrl) {
            const url = await uploadPhoto(await compressImage(dataUrl), 'activity', `${user.id}/nutrition-${meal.toLowerCase()}-${Date.now()}.jpg`);
            if (url) uploadedMealPhotos[meal] = url;
          }
        }
        // Also upload legacy single photo if set
        let nutPhotoUrl: string | null = null;
        if (nutPhoto) {
          nutPhotoUrl = await uploadPhoto(await compressImage(nutPhoto), 'activity', `${user.id}/nutrition-${Date.now()}.jpg`);
        }
        // Store meal photos as JSON string, or single URL for backward compat.
        // Merge in foodItemPhotos (photos from logged favorites + the per-row
        // camera button) so every food photo lands on the activity card. Keys
        // are food names; the activity card renders them with their name as the
        // label. uploadedMealPhotos (manual per-meal photos) take precedence on
        // key collision.
        const foodNames = new Set(foodItems.map(f => f.name));
        const combinedPhotos = { ...Object.fromEntries(Object.entries(foodItemPhotos).filter(([k]) => foodNames.has(k))), ...uploadedMealPhotos };
        const photoUrlToStore = Object.keys(combinedPhotos).length > 0
          ? JSON.stringify(combinedPhotos)
          : nutPhotoUrl;
        // Auto-calculate macros from food items if available
        const autoCalNut = foodItems.reduce((s, f) => s + (parseFloat(f.calories) || 0) * (parseInt(f.qty || '1') || 1), 0);
        const autoProtNut = foodItems.reduce((s, f) => s + (parseFloat((f as any).protein || '0') || 0) * (parseInt(f.qty || '1') || 1), 0);
        const autoCarbsNut = foodItems.reduce((s, f) => s + (parseFloat((f as any).carbs || '0') || 0) * (parseInt(f.qty || '1') || 1), 0);
        const autoFatNut = foodItems.reduce((s, f) => s + (parseFloat((f as any).fat || '0') || 0) * (parseInt(f.qty || '1') || 1), 0);
        const finalProtein = autoProtNut > 0 ? autoProtNut : (protein ? parseFloat(protein) : null);
        const finalCarbs = autoCarbsNut > 0 ? autoCarbsNut : (carbs ? parseFloat(carbs) : null);
        const finalFat = autoFatNut > 0 ? autoFatNut : (fat ? parseFloat(fat) : null);
        const finalCalories = autoCalNut > 0 ? autoCalNut : null;
        // Upload any supplement photos that are still local data: URLs, then
        // store the supplements array (name + uploaded photo_url) on the log.
        let supplementsToStore: { name: string; photo_url: string | null; ingredients?: any[] | null; serving_size?: string | null }[] | null = null;
        if (supplements.length > 0) {
          supplementsToStore = [];
          for (let si = 0; si < supplements.length; si++) {
            const s = supplements[si];
            let url = s.photo_url;
            if (url && url.startsWith('data:')) {
              try { url = await uploadPhoto(await compressImage(url), 'activity', `${user.id}/supplement-${Date.now()}-${si}.jpg`); }
              catch { url = null; }
            }
            supplementsToStore.push({ name: s.name, photo_url: url, ingredients: (s as any).ingredients || null, serving_size: (s as any).serving_size || null } as any);
          }
          // Bump use_count for any supplement that came from a saved favorite
          // so the favorites bar orders most-used first. Fire-and-forget.
          supplements.forEach(s => { if (s.favId) bumpSupplementUse(s.favId, s.favCount || 0); });
        }
        const res = await supabase.from('activity_logs').insert({
          ...base,
          log_type: 'nutrition',
          meal_type: nutSection === "supplements" ? "Supplements" : mealType,
          food_items: foodItems.filter(f => f.name.trim()).length > 0 ? foodItems.filter(f => f.name.trim()) : null,
          supplements: supplementsToStore,
          calories_total: finalCalories,
          protein_g: finalProtein,
          carbs_g: finalCarbs,
          fat_g: finalFat,
          water_oz: water ? parseFloat(water) : null,
          notes: nutNotes || null,
          photo_url: photoUrlToStore,
        }).select('id').single();
        error = res.error;
        if (!error && res.data?.id) savedLogIds.push(res.data.id);
      } else if (logTab === 'wellness') {
        // ── Multi-activity wellness save ─────────────────────────────────
        // Each entry in `wellnessActivities` becomes its own activity_logs
        // row. They all share the same logged_at, is_public, notes, and
        // photo so they group naturally on the profile timeline.
        //
        // Validation: every row must have a real activity type picked. We
        // used to silently drop empty rows, but that masked a UX bug where
        // the form defaulted to "Meditation" and users saved it by accident.
        // Now empty rows block save with a clear error.
        const validActivities = wellnessActivities.filter(a => a.type && a.type.trim());
        if (validActivities.length === 0) {
          setSaveError("Pick at least one activity — open Recovery, Mind & stress, Body work or Fasting.");
          setLoading(false);
          submittingRef.current = false;
          return;
        }

        // Validate Fasting (minimum 12 hours) — applies if Fasting is in the list
        const fastingEntry = validActivities.find(a => a.type === 'Fasting');
        if (fastingEntry) {
          const hours = parseFloat(fastingHours);
          if (!fastingHours.trim() || isNaN(hours)) {
            setSaveError("Enter how many hours you fasted (minimum 12).");
            setLoading(false);
            submittingRef.current = false;
            return;
          }
          if (hours < 12) {
            setSaveError("Fasts under 12 hours don't count — that's just sleeping and breakfast 😅. Remove the fasting entry or fast longer.");
            setLoading(false);
            submittingRef.current = false;
            return;
          }
        }

        // Upload wellness photo once — same URL stored on each row.
        let wellnessUploadedUrl: string | null = null;
        if (wellnessPhotoUrl) {
          wellnessUploadedUrl = await uploadPhoto(await compressImage(wellnessPhotoUrl), 'activity', `${user.id}/wellness-${Date.now()}.jpg`);
        }

        // Build the row for each activity. Sleep + Fasting carry their
        // special detail fields; everything else just uses duration.
        const rows = validActivities.map(act => {
          const row: Record<string, any> = {
            ...base,
            log_type: 'wellness',
            wellness_type: act.type,
            notes: wellnessNotes || null,
            photo_url: wellnessUploadedUrl || null,
          };
          const wlTagged = Array.from(new Set([...wellnessTaggedUsers.map(u => u.id), ...taggedBusinesses.map(b => b.id)]));
          if (wlTagged.length > 0) row.tagged_user_ids = wlTagged;
          if (act.type === 'Fasting' && fastingHours) {
            row.wellness_duration_min = Math.round(parseFloat(fastingHours) * 60);
          } else if (act.duration && act.duration.trim()) {
            const d = parseInt(act.duration);
            if (!isNaN(d)) row.wellness_duration_min = d;
          }
          // wellness_data column is omitted — requires migration:
          // lib/migration-wellness-data.sql. Sleep / steps / HRV detail
          // fields land here once the column exists.
          return row;
        });

        const res = await supabase.from('activity_logs').insert(rows).select('id');
        error = res.error;
        if (!error && Array.isArray(res.data)) {
          for (const row of res.data) {
            if (row?.id) savedLogIds.push(row.id);
          }
        }
      }
    } catch (e: any) {
      error = { message: e?.message || "Network error. Check your connection and try again." };
    }

    setLoading(false);
    if (error) {
      submittingRef.current = false;
      setSaveError(friendlyNetError(error.message) || "Something went wrong. Please try again.");
    } else {
      // The log itself is now saved. Flip to the success screen immediately so
      // the user is NOT held on the spinner while the (currently overloaded) DB
      // grinds through the secondary work below — badges, XP, PR detection and
      // the PR feed-post. The page stays mounted (the `saved` screen renders in
      // place, no navigation), so all of that still completes in the background.
      // This is the fix for saves feeling like they take 20+ seconds: the wait
      // was the chain of follow-up queries, not the save itself.
      setSaved(true);
      // -- Auto-award activity badges ----------------------------------------
      // NOTE: now passes woCategory (standardized) so badge-award can reliably
      // detect category (running/lifting/etc.) instead of keyword-matching
      // the free-text workout name. For multi-wellness saves, we pass the
      // first activity's type — the engine pulls actual counts from the DB
      // anyway, so all the wellness rows we just inserted get counted.
      try {
        const firstWellnessType = wellnessActivities.find(a => a.type)?.type || '';
        const awarded = await awardActivityBadges(user.id, logTab, firstWellnessType, cardioType, woType, woCategory, exercises);
        if (awarded && awarded.length > 0) setNewBadges(awarded);
      } catch {}
      // -- Award XP for level system ----------------------------------------
      // Fires once per (user, category) per UTC day — server enforces the cap.
      // Workouts can award MULTIPLE XP categories — if user logged a combined
      // cardio + lifting session, they get BOTH cardio XP AND workout XP that day.
      try {
        const cardioCategories = new Set(["running", "walking", "biking", "swimming", "rowing"]);
        const xpCategoriesToAward: Array<"workout" | "cardio" | "nutrition" | "wellness"> = [];

        if (logTab === "workout") {
          // Combined-mode: cardio toggle + lifting toggle each award their category
          if (includeCardio || includeLifting) {
            if (includeCardio) xpCategoriesToAward.push("cardio");
            if (includeLifting) xpCategoriesToAward.push("workout");
          } else {
            // Single-mode (hiit/yoga/etc.) — fall back to woCategory
            xpCategoriesToAward.push(cardioCategories.has(woCategory) ? "cardio" : "workout");
          }
        } else if (logTab === "nutrition") {
          xpCategoriesToAward.push("nutrition");
        } else if (logTab === "wellness") {
          xpCategoriesToAward.push("wellness");
        }
        for (const cat of xpCategoriesToAward) await awardXp(user.id, cat);
      } catch (e) {
        console.warn("[post] awardXp failed:", e);
      }
      // -- Sync group-challenge progress from activity_logs ------------------
      // Scans the user's active group goals and updates their contribution
      // based on what's actually in activity_logs right now. Best-effort.
      try { await syncGroupChallengeProgressFor(user.id); } catch {}
      // Roll the just-logged cardio into the user's group-badge contributions
      // for every group they're in (from their join date forward).
      try { await syncGroupBadgesForUser(user.id); } catch {}

      // -- Sync member-challenge progress (auto-tracked challenges) ----------
      // Same recompute pattern for member challenges that have a metric_key
      // set (e.g. "workouts" or "miles_run"). Manual challenges with no
      // metric_key are untouched. Best-effort.
      try { await syncMemberChallengeProgressFor(user.id); } catch {}

      // -- Sync PERSONAL goals (Running miles, Workouts/week, etc.) ---------
      // Hits /api/db?action=update_goals_from_log for each row we just
      // inserted. The handler recomputes each active goal from full history
      // so it's safe to call repeatedly. Without this, posts from /post
      // never bumped goals — only edits made via the profile day card did.
      // Fired in parallel since they're all independent recomputes.
      if (savedLogIds.length > 0) {
        try {
          await Promise.all(savedLogIds.map(logId =>
            fetch('/api/db', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'update_goals_from_log',
                payload: { userId: user.id, logId },
              }),
            }).catch(() => {})
          ));
        } catch {}
      }

      // -- Sync workout buddy matches + rivalry badges (workout-only) -------
      // Wars/buddy progress recomputes from the user's full workout history
      // (not just this log) so a single fire covers any number of matches.
      // Rivalry badges are per-log: the unlock handler checks if THIS log
      // earned first_blood / dominant for any active rivalry.
      //
      // Profile-page edits already wire these up via fireTrackers; the
      // /post path was missing both, which is why workouts logged from
      // /post never advanced wars or unlocked rivalry badges (e.g. "I
      // logged a run and didn't get First Blood").
      if (logTab === 'workout' && savedLogIds.length > 0) {
        const logId = savedLogIds[0];
        try {
          await Promise.all([
            fetch('/api/db', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'buddy_update_from_log',
                payload: { userId: user.id, logId },
              }),
            }).catch(() => {}),
            fetch('/api/db', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'unlock_rivalry_badges',
                payload: { userId: user.id, logId },
              }),
            }).catch(() => {}),
          ]);
        } catch {}
      }

      // -- Notify tagged workout partners ----------------------------------
      // Workout tags only fire when this is a workout log AND there are tagged
      // users. Each tagged user gets a notification. Best-effort: failures
      // here don't block the save flow.
      if (logTab === 'workout' && workoutTaggedUsers.length > 0 && user) {
        const senderName = (user as any)?.profile?.full_name
          || (user as any)?.profile?.username
          || (user as any)?.email
          || "Someone";
        for (const tagged of workoutTaggedUsers) {
          fetch('/api/db', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'create_notification',
              payload: {
                userId: tagged.id,
                fromUserId: user.id,
                type: 'tag',
                referenceId: null,
                body: `${senderName} tagged you in a workout`,
              },
            }),
          }).catch(() => { /* best-effort; UI doesn't block on this */ });
        }
      }
      if (logTab === 'wellness' && wellnessTaggedUsers.length > 0 && user) {
        const senderName = (user as any)?.profile?.full_name || (user as any)?.profile?.username || "Someone";
        const what = wellnessActivities.map(a => a.type).filter(Boolean).slice(0, 2).join(" + ").toLowerCase() || "a wellness session";
        for (const tagged of wellnessTaggedUsers) {
          fetch('/api/db', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'create_notification', payload: { userId: tagged.id, fromUserId: user.id, type: 'tag', referenceId: null, body: `${senderName} tagged you in ${what}` } }),
          }).catch(() => {});
        }
      }
      // -- PR Detection (workout only) ---------------------------------------
      if (logTab === 'workout' && exercises.length > 0) {
        try {
          const detectedPRs = await detectPRs(user.id, exercises);
          if (detectedPRs.length > 0) {
            setNewPRs(detectedPRs);
            // ── PR ticker · auto-post to the feed ─────────────────────
            // When a workout produces one or more PRs we drop a single
            // 'achievement' post into the feed so followers see the
            // milestone. We consolidate multiple PRs from the same
            // workout into one post (rather than spamming N posts) and
            // include the delta vs the user's previous best so it
            // reads like:  "🏆 New PR — Bench 245×5 (+10 lb)" or for a
            // first-ever lift:  "🏆 First Bench PR — 185×8".
            //
            // Best-effort fire-and-forget. Failure here doesn't block
            // the workout save or the in-app PR celebration screen.
            try {
              // Cap PR feed-posts at ONE per day. Logging several PRs in a day
              // was flooding the For You feed. The in-app PR celebration screen
              // and the saved personal_records are unaffected — we only skip the
              // extra *feed posts* once a PR has already been posted today.
              const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0);
              const { count: prPostsToday } = await supabase
                .from('posts')
                .select('id', { count: 'exact', head: true })
                .eq('user_id', user.id)
                .eq('post_type', 'achievement')
                .gte('created_at', dayStart.toISOString());
              if (!POST_PRS_TO_FEED || (prPostsToday && prPostsToday > 0)) {
                // PR feed posts are turned off (and capped at one per day).
              } else {
              const lines = detectedPRs.map(pr => {
                const head = `${pr.exercise} ${pr.weight}×${pr.reps}`;
                if (pr.isNew || pr.previousWeight === undefined) {
                  // First-ever entry for this exercise — no delta to show.
                  return `🏆 First ${head}`;
                }
                const delta = pr.weight - (pr.previousWeight || 0);
                if (delta > 0) {
                  return `🏆 ${head} (+${delta} lb)`;
                }
                // Volume PR (more reps at same/lower weight) — describe
                // the rep gain instead of a weight delta so the post
                // doesn't say "+0 lb" which reads like a bug.
                const repDelta = pr.reps - (pr.previousReps || 0);
                if (repDelta > 0) return `🏆 ${head} (+${repDelta} reps)`;
                return `🏆 ${head}`;
              });
              const caption = detectedPRs.length === 1
                ? lines[0]
                : `${detectedPRs.length} New PRs!\n${lines.join('\n')}`;
              const prPostRow: any = {
                user_id: user.id,
                caption,
                media_url: null,
                media_urls: null,
                media_type: null,
                post_type: 'achievement',
                location: null,
                location_id: null,
                is_public: true,
                tagged_user_ids: [],
              };
              let { error: prPostErr } = await supabase.from('posts').insert(prPostRow);
              // Same back-compat fallbacks the regular post-create flow uses
              // (older DBs may lack tagged_user_ids / location_id columns).
              if (prPostErr && /tagged_user_ids/i.test(prPostErr.message || '')) {
                delete prPostRow.tagged_user_ids;
                ({ error: prPostErr } = await supabase.from('posts').insert(prPostRow));
              }
              if (prPostErr && /location_id/i.test(prPostErr.message || '')) {
                delete prPostRow.location_id;
                ({ error: prPostErr } = await supabase.from('posts').insert(prPostRow));
              }
              // If the post still failed (e.g. post_type enum doesn't have
              // 'achievement' yet on this DB), retry once as 'general' so
              // the achievement still ships even on un-migrated schemas.
              if (prPostErr && /post_type/i.test(prPostErr.message || '')) {
                prPostRow.post_type = 'general';
                await supabase.from('posts').insert(prPostRow);
              }
              }
            } catch { /* feed-post creation is non-fatal */ }
          }
        } catch {}
      }
    }
  }

  // -- Badge auto-award engine -----------------------------------------------
  // Called after every successful activity log. Reads the user's counts from
  // activity_logs and awards any new tier badges they've earned.
  //
  // Uses the standardized workout_category column (not free-text workout_type)
  // to reliably identify running / lifting / yoga / etc. Also aware of the
  // expanded 8-tier ladder: 1 / 5 / 20 / 50 / 100 / 200 / 500 / 1000.
  async function awardActivityBadges(
    userId: string,
    tab: LogTab,
    wType: string,
    cType: string,
    woT: string,
    woCat: string,
    exs: any[]
  ) {
    // Pre-fetch existing badge IDs once instead of upserting blindly. The old
    // version did 30+ upserts per save (one per threshold check) and let the
    // DB silently ignore duplicates. This way we know exactly what's NEW so
    // we can toast the user about it after the save completes.
    const { data: existingRows } = await supabase
      .from('badges')
      .select('badge_id')
      .eq('user_id', userId);
    const existing = new Set((existingRows || []).map((r: any) => r.badge_id));

    // Newly-awarded badges (in this save). Collected and returned to caller
    // so the saved-confirmation screen can render a toast.
    const newlyAwarded: string[] = [];

    // Insert helper — only fires DB call when badge is genuinely new.
    async function award(badgeId: string) {
      if (existing.has(badgeId)) return;
      const { error } = await supabase.from('badges').insert({
        user_id: userId,
        badge_id: badgeId,
        note: 'auto',
      });
      if (!error) {
        existing.add(badgeId);
        newlyAwarded.push(badgeId);
      }
    }

    // Count logs matching a filter. Supports eq and ilike via 'ilike:' prefix.
    async function countLogs(filters: Record<string, any>): Promise<number> {
      let q = supabase.from('activity_logs').select('id', { count: 'exact', head: true }).eq('user_id', userId);
      for (const [key, val] of Object.entries(filters)) {
        if (typeof val === 'string' && val.startsWith('ilike:')) {
          q = (q as any).ilike(key, val.replace('ilike:', ''));
        } else if (typeof val === 'string' && val.startsWith('gte:')) {
          q = (q as any).gte(key, val.replace('gte:', ''));
        } else {
          q = (q as any).eq(key, val);
        }
      }
      const { count } = await q;
      return count || 0;
    }

    // ── Ladder-based auto-award ────────────────────────────────────────────
    // For each ladder family with a counterSource, compute the user's count
    // from activity_logs and award all tier badges they've crossed.

    // Helper — award all tiers up to `count` for a given easy-ladder prefix.
    async function awardLadder(prefix: string, count: number) {
      const thresholds = [1, 5, 20, 50, 100, 200, 500, 1000];
      for (const t of thresholds) {
        if (count >= t) await award(`${prefix}-${t}`);
        else break; // ascending — no point checking higher
      }
    }

    // ── Total Workouts (any log_type='workout') ─────────────────────────
    if (tab === 'workout') {
      const totalWorkouts = await countLogs({ log_type: 'workout' });
      await awardLadder('workouts', totalWorkouts);

      // Per-category ladders. Maps workout_category → ladder prefix.
      // running, walking, biking, swimming, rowing → cardio ladders
      // lifting → lifts ladder
      // yoga, pilates → wellness ladders
      // hiit, boxing, sports → cardio ladders
      const categoryLadders: Record<string, string> = {
        running:  'runs',
        walking:  'walks',
        biking:   'biking',
        swimming: 'swimming',
        rowing:   'rowing',
        lifting:  'lifts',
        yoga:     'yoga',
        pilates:  'pilates',
        hiit:     'hiit',
        boxing:   'boxing',
        sports:   'sports',
      };
      const ladderPrefix = categoryLadders[woCat];
      if (ladderPrefix) {
        const count = await countLogs({ log_type: 'workout', workout_category: woCat });
        await awardLadder(ladderPrefix, count);
      }

      // 5K ladder — running workouts with any cardio entry ≥ 3.1 mi.
      // Recount client-side after each log so tier awards fire correctly.
      if (woCat === 'running') {
        try {
          const { data: runRows } = await supabase
            .from('activity_logs')
            .select('cardio')
            .eq('user_id', userId)
            .eq('log_type', 'workout')
            .eq('workout_category', 'running');
          let fives = 0;
          for (const row of (runRows || []) as any[]) {
            const entries = Array.isArray(row.cardio) ? row.cardio : [];
            if (entries.some((c: any) => (parseFloat(String(c.distance ?? '')) || 0) >= 3.1)) {
              fives++;
            }
          }
          if (fives > 0) await awardLadder('5k', fives);
        } catch { /* non-fatal */ }
      }

      // Early Bird (4–7am) and Night Owl (9pm–4am) — counted from each
      // workout's logged time in the user's own timezone.
      try {
        const times: string[] = [];
        for (let off = 0; off < 5000; off += 1000) {
          const { data: page } = await supabase
            .from('activity_logs')
            .select('logged_at')
            .eq('user_id', userId)
            .eq('log_type', 'workout')
            .order('logged_at', { ascending: true })
            .range(off, off + 999);
          if (!page?.length) break;
          for (const r of page as any[]) times.push(r.logged_at);
          if (page.length < 1000) break;
        }
        const { early, night } = countEarlyNight(times);
        if (early > 0) await awardLadder('early-bird', early);
        if (night > 0) await awardLadder('night-owl', night);
      } catch { /* non-fatal */ }

      // ── Workout Partner ladder ───────────────────────────────────────────
      // Counts workouts where tagged_user_ids has at least one entry. The
      // engine is idempotent — re-running on every save is safe because
      // award() short-circuits on already-earned badge ids. Only runs on
      // workout saves; tagging on a Share-to-Feed post does NOT count.
      try {
        const { data: partnerRows } = await supabase
          .from('activity_logs')
          .select('tagged_user_ids')
          .eq('user_id', userId)
          .eq('log_type', 'workout')
          .not('tagged_user_ids', 'is', null);
        const partnerCount = ((partnerRows || []) as any[]).filter(
          (r) => Array.isArray(r.tagged_user_ids) && r.tagged_user_ids.length > 0
        ).length;
        if (partnerCount > 0) await awardLadder('partner', partnerCount);
      } catch { /* non-fatal — table may not have tagged_user_ids yet */ }
    }

    // ── Wellness ladders ──────────────────────────────────────────────────
    if (tab === 'wellness') {
      const totalWellness = await countLogs({ log_type: 'wellness' });
      await awardLadder('wellness', totalWellness);

      // wellness_type drives sub-ladders. Use ilike for case-insensitive match.
      const wellnessLadders: { types: string[]; prefix: string }[] = [
        { types: ['meditation'],                prefix: 'meditation' },
        { types: ['cold plunge', 'ice bath'],   prefix: 'cold-plunge' },
        // Plain "sauna" matches both Sauna and Infrared Sauna logs since infrared
        // is a sauna variant. The infrared-only ladder below is additional, not exclusive.
        { types: ['sauna'],                     prefix: 'sauna' },
        { types: ['infrared sauna'],            prefix: 'infrared-sauna' },
        { types: ['stretching'],                prefix: 'stretching' },
        { types: ['red light'],                 prefix: 'red-light' },
        { types: ['massage'],                   prefix: 'massage' },
        { types: ['float tank'],                prefix: 'float-tank' },
        { types: ['journaling'],                prefix: 'journaling' },
        { types: ['sunlight', 'grounding'],     prefix: 'sunlight' },
      ];
      for (const wl of wellnessLadders) {
        if (!wl.types.some(t => wType?.toLowerCase().includes(t))) continue;
        // Sum across all matching wellness_type variants
        let count = 0;
        for (const t of wl.types) {
          count += await countLogs({ log_type: 'wellness', wellness_type: `ilike:%${t}%` });
        }
        await awardLadder(wl.prefix, count);
      }

      // Fasting ladder — counts only fasts where wellness_duration_min >= 720
      // (12 hours × 60). Anything shorter is rejected at save time so this is a
      // safety check only. The hours don't affect badge progress beyond crossing
      // the 12h threshold — every qualifying fast counts as one toward the ladder.
      if (wType?.toLowerCase().includes('fasting')) {
        const fastingCount = await countLogs({
          log_type: 'wellness',
          wellness_type: 'ilike:%fasting%',
          wellness_duration_min: 'gte:720',
        });
        await awardLadder('fasting-12h', fastingCount);

        // Also award the existing 24h "Fasting Pro" credential on any 24h+ fast
        const has24h = await countLogs({
          log_type: 'wellness',
          wellness_type: 'ilike:%fasting%',
          wellness_duration_min: 'gte:1440',
        });
        if (has24h > 0) await award('fasting');
      }
    }

    // ── Nutrition ─────────────────────────────────────────────────────────
    if (tab === 'nutrition') {
      const totalNutrition = await countLogs({ log_type: 'nutrition' });
      await awardLadder('nutrition', totalNutrition);
    }

    // ── Posts (always check on any save — posts table separate) ──────────
    {
      const { count } = await supabase
        .from('posts')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId);
      if (count !== null && count !== undefined) await awardLadder('posts', count);
    }

    // ── Followers (separate table) ────────────────────────────────────────
    {
      const { count } = await supabase
        .from('follows')
        .select('follower_id', { count: 'exact', head: true })
        .eq('following_id', userId);
      if (count !== null && count !== undefined) await awardLadder('followers', count);
    }

    // ── Strength weight badges (auto-detect from logged exercises) ────────
    // Find heaviest weight per lift type in the just-saved session, plus
    // historical max from previous sessions, then award appropriate tiers.
    if (tab === 'workout' && woCat === 'lifting' && exs.length > 0) {
      // Helper: classify exercise name into bench/squat/deadlift bucket
      function classifyLift(name: string): 'bench' | 'squat' | 'deadlift' | null {
        const n = name.toLowerCase();
        if (n.includes('bench')) return 'bench';
        if (n.includes('squat')) return 'squat';
        if (n.includes('deadlift')) return 'deadlift';
        return null;
      }
      // Find max weight per lift type from current session
      const maxes: Record<string, number> = { bench: 0, squat: 0, deadlift: 0 };
      for (const ex of exs) {
        const bucket = classifyLift(ex.name || ex.exercise || '');
        if (!bucket) continue;
        const sets = ex.sets || [];
        for (const s of sets) {
          const w = Number(s.weight ?? s.weight_lbs ?? 0);
          if (w > maxes[bucket]) maxes[bucket] = w;
        }
      }
      // Award strength tiers if any max crosses threshold
      const weightThresholds = [200, 300, 400, 500];
      for (const [bucket, max] of Object.entries(maxes)) {
        if (max <= 0) continue;
        for (const t of weightThresholds) {
          if (max >= t) await award(`${bucket}-${t}`);
          else break;
        }
      }
      // Total = sum of bench + squat + deadlift max
      const totalLift = maxes.bench + maxes.squat + maxes.deadlift;
      const totalThresholds = [800, 1000, 1300, 1500];
      for (const t of totalThresholds) {
        if (totalLift >= t) await award(`total-${t}`);
        else break;
      }
    }


    return newlyAwarded;
  }

  // uploadPhoto imported from @/lib/uploadPhoto · uses server-side API to bypass storage RLS

  async function handlePost() {
    if (!user) {
      setSaveError("You must be logged in. Please refresh and sign in again.");
      return;
    }
    if (submittingRef.current || loading || posted) return; // hard lock · ref fires before state re-render
    submittingRef.current = true;
    setLoading(true);
    setSaveError(null);

    const profileOk = await ensureProfile();
    if (!profileOk) {
      setSaveError("Could not verify your profile. Please refresh and try again.");
      setLoading(false);
      submittingRef.current = false;
      return;
    }

    // Upload all carousel media (mixed image+video supported).
    // Runs uploads in PARALLEL via Promise.all — previously this was a
    // sequential for-loop where photo 2 waited for photo 1 to finish,
    // etc. For a 3-photo post that was ~3x slower than necessary.
    const itemsToUpload = feedPhotos.length > 0
      ? feedPhotos.map((src, i) => ({ src, type: feedPhotoTypes[i] || 'image' as const }))
      : (feedPhoto ? [{ src: feedPhoto, type: 'image' as const }] : []);

    const uploadResults = await Promise.all(
      itemsToUpload.map(async (item: { src: string; type: 'image' | 'video' }, idx: number) => {
        try {
          // Already-uploaded photo (e.g. attached from a saved favorite) —
          // it's an https URL in storage, not a data URL. Pass it straight
          // through; no need to re-compress or re-upload.
          if (item.src.startsWith('http')) {
            return { url: item.src, type: item.type, idx };
          }
          if (item.type === 'video') {
            // Direct-to-Supabase upload bypasses Vercel's body limit. RLS
            // policy requires the path to start with the user's UUID.
            const mimeMatch = item.src.match(/^data:(video\/[^;]+)/);
            const mime = mimeMatch ? mimeMatch[1] : 'video/mp4';
            const ext = mime.split('/')[1] || 'mp4';
            const base64 = item.src.split(',')[1] || '';
            const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
            const file = new File([bytes], `upload.${ext}`, { type: mime });
            // idx (not a running counter) keeps filenames unique even
            // though all uploads fire at once.
            const path = `${user.id}/posts/${Date.now()}-${idx}.${ext}`;
            const url = await uploadPhotoDirect(file, 'posts', path);
            return { url, type: item.type, idx };
          } else {
            const compressed = await compressImage(item.src);
            const url = await uploadPhoto(compressed, 'posts', `${user.id}/${Date.now()}-${idx}.jpg`);
            return { url, type: item.type, idx };
          }
        } catch {
          return { url: null, type: item.type, idx };
        }
      })
    );

    // Preserve carousel order (Promise.all resolves in input order, but
    // we sort by idx defensively) and drop any failed uploads.
    const uploadedUrls: string[] = [];
    const uploadedTypes: ('image' | 'video')[] = [];
    const uploadedPositions: number[] = [];
    for (const r of uploadResults.sort((a: { idx: number }, b: { idx: number }) => a.idx - b.idx)) {
      if (r.url) {
        uploadedUrls.push(r.url);
        uploadedTypes.push(r.type);
        uploadedPositions.push(Math.round(feedPhotoPos[itemsToUpload[r.idx]?.src] ?? 50));
      }
    }
    // If the user attached media but every upload failed, surface that instead of
    // silently posting text-only.
    if (itemsToUpload.length > 0 && uploadedUrls.length === 0) {
      setLoading(false);
      submittingRef.current = false;
      setSaveError("Couldn't upload your media. Try again, or remove the attachment to post text-only.");
      return;
    }
    const mediaUrl = uploadedUrls[0] || null;
    const firstType = uploadedTypes[0] || null;

    try {
      const insertRow: any = {
        user_id: user.id,
        caption: caption || null,
        media_url: mediaUrl,
        media_urls: uploadedUrls.length > 1 ? uploadedUrls : null,
        media_types: uploadedUrls.length > 0 ? uploadedTypes : null,
        media_type: firstType, // legacy single-type column — first item's type
        // Where each photo sits in the 4:5 frame (FIT-69). Only sent when moved.
        ...(uploadedPositions.some(p => p !== 50) ? { media_positions: uploadedPositions } : {}),
        post_type: 'general' as any,
        // Location — when LocationPicker selected a real pin, write its id
        // AND its display name to the legacy `location` text column so old
        // queries that read posts.location still show the place name. If
        // the user typed something free-form, only the text field is set.
        location: pickedLocation?.name || location || null,
        location_id: pickedLocation?.id || null,
        is_public: true,
        // Tagged users + tagged businesses — drives @mention notifications,
        // the "tagged in" tab, and the business Community tab. Deduped.
        tagged_user_ids: Array.from(new Set([
          ...feedTaggedUsers.map(u => u.id),
          ...taggedBusinesses.map(b => b.id),
        ])),
      };
      let { error } = await supabase.from('posts').insert(insertRow);
      if (error && /media_positions/i.test(error.message || '')) {
        delete insertRow.media_positions;
        ({ error } = await supabase.from('posts').insert(insertRow));
      }
      // Graceful fallback if the migration hasn't been run yet — drop new column and retry.
      if (error && /media_types/i.test(error.message || '')) {
        delete insertRow.media_types;
        ({ error } = await supabase.from('posts').insert(insertRow));
      }
      // Same fallback for tagged_user_ids — back-compat with un-migrated DBs.
      if (error && /tagged_user_ids/i.test(error.message || '')) {
        delete insertRow.tagged_user_ids;
        ({ error } = await supabase.from('posts').insert(insertRow));
      }
      // Same fallback for location_id — older DB rows / pre-migration
      // schemas don't have this column. Strip and retry; the text-only
      // location field already has the place name.
      if (error && /location_id/i.test(error.message || '')) {
        delete insertRow.location_id;
        ({ error } = await supabase.from('posts').insert(insertRow));
      }
      setLoading(false);
      if (error) {
        submittingRef.current = false;
        setSaveError(error.message || "Something went wrong. Please try again.");
      } else {
        // The post row exists in the DB now — confirm to the user
        // IMMEDIATELY. Everything below (analytics, tag/mention
        // notifications, badge awards, XP) is post-hoc housekeeping that
        // doesn't need to block the user staring at a spinner. Previously
        // these ran as sequential awaits before setPosted, adding several
        // seconds of dead time after the post was already saved.
        setPosted(true);
        // ref stays true · post is done, we never want another submit

        // Fire-and-forget background work. Not awaited — runs after the
        // user has already been told the post succeeded.
        (async () => {
          // Analytics.
          track("post_created", {
            has_photo: !!mediaUrl,
            photo_count: uploadedUrls.length,
            has_caption: !!caption,
            has_location: !!location,
            tag_count: feedTaggedUsers.length,
          });

          // Notify each explicitly-tagged user.
          if (feedTaggedUsers.length > 0 && user) {
            const senderName = (user as any)?.profile?.full_name
              || (user as any)?.profile?.username
              || (user as any)?.email
              || "Someone";
            for (const tagged of feedTaggedUsers) {
              fetch('/api/db', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  action: 'create_notification',
                  payload: {
                    userId: tagged.id,
                    fromUserId: user.id,
                    type: 'tag',
                    referenceId: null,
                    body: `${senderName} tagged you in a post`,
                  },
                }),
              }).catch(() => {});
            }
          }

          // @mention notifications — parse caption for @usernames not
          // already in the explicit tag list.
          if (caption && user) {
            try {
              const re = /(?:^|\s)@([a-zA-Z0-9_]{2,32})/g;
              const mentioned = new Set<string>();
              let m: RegExpExecArray | null;
              while ((m = re.exec(caption)) !== null) {
                mentioned.add(m[1].toLowerCase());
              }
              if (mentioned.size > 0) {
                const taggedUsernames = new Set(feedTaggedUsers.map(t => t.username?.toLowerCase()).filter(Boolean));
                const toNotify = Array.from(mentioned).filter(u => !taggedUsernames.has(u));
                if (toNotify.length > 0) {
                  const { data: foundUsers } = await supabase
                    .from('users')
                    .select('id, username')
                    .in('username', toNotify);
                  const senderName = (user as any)?.profile?.full_name
                    || (user as any)?.profile?.username
                    || "Someone";
                  for (const fu of (foundUsers || []) as any[]) {
                    if (fu.id === user.id) continue;
                    fetch('/api/db', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        action: 'create_notification',
                        payload: {
                          userId: fu.id,
                          fromUserId: user.id,
                          type: 'mention',
                          referenceId: null,
                          body: `${senderName} mentioned you in a post`,
                        },
                      }),
                    }).catch(() => {});
                  }
                }
              }
            } catch { /* best-effort */ }
          }

          // Auto-award post badges.
          try {
            const { count } = await supabase.from('posts').select('id', { count: 'exact', head: true }).eq('user_id', user.id);
            const postCount = count || 1;
            if (postCount === 1) {
              await supabase.from('badges').insert({ user_id: user.id, badge_id: 'first-post' }).match({ user_id: user.id, badge_id: 'first-post' });
            }
            if (postCount >= 10) {
              await supabase.from('badges').insert({ user_id: user.id, badge_id: '10-posts' }).match({ user_id: user.id, badge_id: '10-posts' });
            }
          } catch {}

          // Award XP for feed post (server enforces 3/day cap).
          try { await awardXp(user.id, "feed_post"); } catch (e) { console.warn("[post] feed_post XP failed:", e); }
        })();
      }
    } catch (e: any) {
      setLoading(false);
      submittingRef.current = false;
      setSaveError(e?.message || "Network error. Check your connection and try again.");
    }
  }

  const SaveErrorBanner = () => saveError ? (
    <div style={{ background: "#FEE2E2", border: "1.5px solid #FECACA", borderRadius: 14, padding: "12px 16px", fontSize: 13, color: "#DC2626", fontWeight: 600 }}>
      {"\u26A0\uFE0F"} {saveError}
    </div>
  ) : null;

  const PrivacyToggle = () => (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", background: C.white, borderRadius: 16, padding: "14px 18px", border: `2px solid ${C.greenMid}`, marginBottom: 4 }}>
      <div>
        <div style={{ fontWeight: 700, fontSize: 14, color: C.text }}>{isPrivate ? "🔒 Private" : "🌐 Public on Profile"}</div>
        <div style={{ fontSize: 12, color: C.sub, marginTop: 2 }}>
          {isPrivate ? "Only you can see this" : "Visible on your profile to followers"}
        </div>
      </div>
      <button onClick={() => setIsPrivate(p => !p)} style={{
        width: 52, height: 28, borderRadius: 14, border: "none", cursor: "pointer", position: "relative",
        background: isPrivate ? "#E5E7EB" : C.blue, transition: "background 0.2s",
      }}>
        <div style={{
          width: 22, height: 22, borderRadius: "50%", background: "#fff",
          position: "absolute", top: 3, transition: "left 0.2s",
          left: isPrivate ? 3 : 27,
          boxShadow: "0 1px 4px rgba(0,0,0,0.15)",
        }} />
      </button>
    </div>
  );

  // Inline share button for PR celebration screen
  function SharePRButton({ prExercise, prWeight, prReps, username, displayName }: {
    prExercise?: string; prWeight?: number; prReps?: number; username: string; displayName: string;
  }) {
    const [open, setOpen] = useState(false);
    const ShareCardDyn = require("@/components/ShareCard").default;
    return (
      <>
        {open && <ShareCardDyn
          data={{ type: "pr", username, displayName, prExercise, prWeight, prReps, prBadge: true }}
          onClose={() => setOpen(false)}
        />}
        <button
          onClick={() => setOpen(true)}
          style={{ flex: 1, padding: "13px 0", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)", color: "#fff", fontSize: 14, fontWeight: 800, cursor: "pointer" }}
        >
          📤 Share PR Card
        </button>
      </>
    );
  }

  if (saved) {
    const hasPRs = newPRs.length > 0;
    const hasNewBadges = newBadges.length > 0;
    // Give user time to see badge unlocks before auto-redirect. PR screen
    // already requires manual dismiss, but badge-only unlocks need extra time.
    const redirectDelay = hasNewBadges ? 4500 : 1500;
    if (!hasPRs && !doneTimerRef.current) doneTimerRef.current = setTimeout(onDone, redirectDelay + 600);
    const firstPR = newPRs[0];
    // Look up badge metadata for the awarded IDs (emoji + label)
    const awardedBadgeMeta = newBadges
      .map(id => BADGES.find(b => b.id === id))
      .filter(Boolean) as typeof BADGES;
    return (
      <div style={{ background: C.bg, minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, padding: "0 24px" }}>
        {/* ShareCard modal (lazy import avoids SSR issues) */}
        {typeof window !== "undefined" && (() => {
          const [showShare, setShowShare] = ([] as any);
          return null; // handled inline below via local state
        })()}
        <div style={{ fontSize: 64 }}>{hasPRs ? "🏆" : "✓"}</div>
        <div style={{ fontSize: 24, fontWeight: 900, color: "#4A9D6E" }}>
          {hasPRs ? `${newPRs.length} New PR${newPRs.length > 1 ? "s" : ""}! 🎉` : "Saved to Log!"}
        </div>
        {hasPRs && (
          <div style={{ background: "#111811", borderRadius: 18, padding: "16px 20px", width: "100%", maxWidth: 380, border: "2px solid #F5A623" }}>
            {newPRs.map((pr, i) => (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderBottom: i < newPRs.length - 1 ? "1px solid #1B231E" : "none" }}>
                <span style={{ fontSize: 22 }}>🏆</span>
                <div>
                  <div style={{ fontWeight: 800, fontSize: 14, color: "#F5A623" }}>{pr.exercise}</div>
                  <div style={{ fontSize: 12, color: "#4A9D6E" }}>{pr.weight}lbs · {pr.reps} reps{pr.isNew ? " · First PR!" : " · New Best!"}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        {/* Badge unlocks — shown when the auto-award engine returned new
            badges. Card is purple-bordered so it's distinct from PR cards. */}
        {hasNewBadges && awardedBadgeMeta.length > 0 && (
          <div style={{ background: "linear-gradient(135deg,#0E1311,#1B231E)", borderRadius: 18, padding: "16px 20px", width: "100%", maxWidth: 380, border: "2px solid #4A9D6E", boxShadow: "0 0 24px rgba(74,157,110,0.4)" }}>
            <div style={{ fontWeight: 900, fontSize: 14, color: "#D4E5DA", marginBottom: 10, letterSpacing: 0.5 }}>
              ✨ {awardedBadgeMeta.length} NEW BADGE{awardedBadgeMeta.length > 1 ? "S" : ""} UNLOCKED!
            </div>
            {awardedBadgeMeta.map((b, i) => (
              <div key={b.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderBottom: i < awardedBadgeMeta.length - 1 ? "1px solid #2A3A2A" : "none" }}>
                <BadgeIcon id={b.id} emoji={b.emoji} size={26} imgSize={48} />
                <div>
                  <div style={{ fontWeight: 800, fontSize: 14, color: "#fff" }}>{b.label}</div>
                  <div style={{ fontSize: 12, color: "#4A9D6E" }}>{b.desc}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div style={{ fontSize: 14, color: C.sub, marginTop: 8 }}>{isPrivate ? "🔒 Saved privately" : "🌐 Visible on your profile"}</div>
        {hasPRs ? (
          <div style={{ display: "flex", gap: 12, marginTop: 8, width: "100%", maxWidth: 380 }}>
            <SharePRButton
              prExercise={firstPR?.exercise}
              prWeight={firstPR?.weight}
              prReps={firstPR?.reps}
              username={user?.email?.split("@")[0] || "user"}
              displayName={user?.user_metadata?.full_name || user?.email?.split("@")[0] || "User"}
            />
            <button
              onClick={() => router.push("/profile")}
              style={{ flex: 1, padding: "13px 0", borderRadius: 14, border: "1.5px solid #1B231E", background: "#111811", color: "#9CA3AF", fontSize: 14, fontWeight: 700, cursor: "pointer" }}
            >
              View Profile →
            </button>
          </div>
        ) : null}
        {hasPRs && (
          <button onClick={onDone} style={{ marginTop: 6, padding: "10px 18px", borderRadius: 14, border: "1.5px dashed #2A3A2A", background: "transparent", color: "#4A9D6E", fontSize: 13, fontWeight: 800, cursor: "pointer" }}>
            ＋ Log something else
          </button>
        )}
        {!hasPRs && (
          <div style={{ display: "flex", gap: 10, marginTop: 10, width: "100%", maxWidth: 380 }}>
            <button onClick={() => { if (doneTimerRef.current) clearTimeout(doneTimerRef.current); onDone(); }}
              style={{ flex: 1, padding: "13px 0", borderRadius: 14, border: "none", background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)", color: "#fff", fontSize: 14, fontWeight: 800, cursor: "pointer" }}>
              ＋ Log something else
            </button>
            <button onClick={() => { if (doneTimerRef.current) clearTimeout(doneTimerRef.current); router.push("/profile"); }}
              style={{ flex: 1, padding: "13px 0", borderRadius: 14, border: "1.5px solid #1B231E", background: "#111811", color: "#9CA3AF", fontSize: 14, fontWeight: 700, cursor: "pointer" }}>
              View Profile →
            </button>
          </div>
        )}
      </div>
    );
  }

  if (posted) {
    setTimeout(() => router.push("/feed"), 1500);
    return (
      <div style={{ background: C.bg, minHeight: "100vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12 }}>
        <div style={{ fontSize: 64 }}>🎉</div>
        <div style={{ fontSize: 24, fontWeight: 900, color: "#4A9D6E" }}>Posted to Feed!</div>
        <div style={{ fontSize: 14, color: C.sub, marginTop: 8 }}>🌐 Visible to your followers</div>
        <div style={{ fontSize: 13, color: C.sub, marginTop: 4 }}>Taking you to the feed...</div>
      </div>
    );
  }

  // ── Box-funnel helpers ─────────────────────────────────────────────────
  function openFunnelTab(t: "workout" | "nutrition" | "wellness" | "feed") {
    if (t === "feed") { setMainMode("feed"); setFunnel("form"); }
    else if (t === "workout") { setMainMode("log"); setLogTab("workout"); setFunnel("workoutChoice"); }
    else { setMainMode("log"); setLogTab(t); setFunnel("form"); }
    setWoSection(null);
    setNutSection(null); setNutMeal(null);
    setWlSection(null);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  }
  function openMeal(m: string) {
    const d = mealDraftsRef.current[m];
    setMealType(m);
    setFoodItems(d?.items || []);
    setNutNotes(d?.notes || "");
    setFavMealName(""); setFavMealMsg(null);
    setNutMeal(m);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  }
  function closeMeal() {
    if (nutMeal) mealDraftsRef.current[nutMeal] = { items: foodItems, notes: nutNotes };
    setFoodItems([]); setNutNotes("");
    setNutMeal(null);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  }
  // Save what's on the meal page as a favorite for THIS meal (photo included).
  async function saveMealFavorite() {
    if (!user?.id || favMealBusy) return;
    const items = foodItems.filter(f => f.name.trim());
    if (items.length === 0) { setFavMealMsg("Add a food first."); return; }
    setFavMealBusy(true); setFavMealMsg(null);
    try {
      let photo: string | null = mealPhotos[mealType] || null;
      if (photo && photo.startsWith("data:")) {
        try { photo = await uploadPhoto(await compressImage(photo), "posts", `${user.id}/fav-${Date.now()}.jpg`); } catch { photo = null; }
        if (photo) setMealPhotos(p => ({ ...p, [mealType]: photo! }));
      }
      const name = favMealName.trim();
      let ok: any = null;
      if (items.length === 1 && !name) {
        ok = await saveFood(user.id, { ...(items[0] as SavedFoodItem), photoUrl: items[0].photoUrl || photo || undefined }, mealType);
      } else {
        ok = await saveMeal(user.id, name || `My ${mealType.toLowerCase()}`, items as SavedFoodItem[], mealType, photo);
      }
      if (ok) { setFavMealMsg(`⭐ Saved to your ${mealType.toLowerCase()} favorites`); setFavoritesRefreshKey(k => k + 1); }
      else setFavMealMsg("Couldn't save — it may already be saved.");
    } finally { setFavMealBusy(false); }
  }
  function openWoSection(s: WoSection) {
    if (s === "cardio" && cardios.length === 0) setCardios([newCardioEntry()]);
    setWoSection(s);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  }
  // showPicker=false when we're about to load an existing workout ("Add to
  // workout"), so the "What are you training today?" screen only appears for
  // a brand-new workout.
  function startNewWorkout(showPicker: boolean = true) {
    setTodayLogId(null); setResumedLabel(null);
    setExercises([]); setCardios([newCardioEntry()]);
    setWoType(""); setWoNotes(""); setWoDate(""); setWoTime("");
    setWoDuration(""); setWoDurationSec(""); setWoCategory("lifting");
    setOtherTypeDuration(""); setOtherTypeDurationSec("");
    setWoPhoto(null); setWoOutdoor(false); setWoPlaylist(""); setWorkoutTaggedUsers([]); setTaggedBusinesses([]);
    setLoadedPlanLabel(null);
    setMuscleGroups([]);
    setMainMode("log"); setLogTab("workout"); setWoSection(null); setFunnel(showPicker ? "muscles" : "form");
    if (typeof window !== "undefined") window.scrollTo(0, 0);
    if (showPicker) loadLastMuscles();
  }
  // "Last time: Back + Biceps" hint on the muscle-group screen.
  async function loadLastMuscles() {
    if (!user) return;
    try {
      const { data, error } = await (supabase as any).from('activity_logs')
        .select('muscle_groups')
        .eq('user_id', user.id).eq('log_type', 'workout')
        .not('muscle_groups', 'is', null)
        .order('logged_at', { ascending: false }).limit(1);
      if (error) return; // column not added yet — just hide the hint
      const g = data?.[0]?.muscle_groups;
      setLastMuscles(Array.isArray(g) && g.length ? g : null);
    } catch { /* hint is optional */ }
  }
  async function openAddPicker() {
    setAddPickOpen(true);
    if (!user) return;
    try {
      const now = new Date();
      const yStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const tStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const tEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      const { data } = await supabase.from('activity_logs')
        .select('id, workout_type, workout_category, logged_at')
        .eq('user_id', user.id).eq('log_type', 'workout')
        .gte('logged_at', yStart.toISOString()).lt('logged_at', tEnd.toISOString())
        .order('logged_at', { ascending: false });
      const rows: any[] = data || [];
      const pick = (r: any) => r ? { id: r.id, type: r.workout_type || (WORKOUT_CATEGORIES.find(c => c.id === r.workout_category)?.label ?? 'Workout') } : null;
      setRecentWorkouts({
        today: pick(rows.find(r => new Date(r.logged_at) >= tStart)),
        yesterday: pick(rows.find(r => new Date(r.logged_at) < tStart)),
      });
    } catch { setRecentWorkouts({ today: null, yesterday: null }); }
  }
  async function addToWorkout(which: "today" | "yesterday") {
    const w = recentWorkouts?.[which];
    if (!w) return;
    setAddPickOpen(false);
    startNewWorkout(false);
    await resumeTodayWorkout(w.id);
    setResumedLabel(which === "today" ? "today's" : "yesterday's");
    setFunnel("form"); setWoSection(null);
  }

  const TAB_DEFS = [
    { key: "workout" as LogTab, icon: "💪", label: "Workout", color: "#4A9D6E" },
    { key: "nutrition" as LogTab, icon: "🥗", label: "Nutrition", color: "#4A9D6E" },
    { key: "wellness" as LogTab, icon: "🧘", label: "Wellness", color: "#4A9D6E" },
  ];

  const secExercises = exercises.filter(ex => exGroup(ex) === woSection);
  const addExercise = (circuit = false) => {
    const idx = exercises.length;
    exCountRef.current = idx + 1;
    setExercises(ex => [...ex, circuit
      ? { ...newCircuit(), group: "abs" as ExGroup }
      : { name: "", sets: "3", reps: "10", weight: "", weights: ["", "", ""], repsArr: ["10", "10", "10"], group: woSection as ExGroup, bodyweight: woSection !== "lifting" }]);
    setOpenEx(idx);
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  };
  // Leave the exercise editor; drop it if it was never filled in.
  const closeExercise = () => {
    const i = openEx;
    setOpenEx(null);
    if (i !== null) setExercises(exs => {
      const x = exs[i];
      if (x && !x.isCircuit && !x.name.trim()) { exCountRef.current = exs.length - 1; return exs.filter((_, j) => j !== i); }
      return exs;
    });
    if (typeof window !== "undefined") window.scrollTo(0, 0);
  };
  const exSummary = (ex: Exercise): { top: string; bottom: string } => {
    if (ex.isCircuit) {
      const moves = (ex.circuitMoves || []).filter(m => m.trim()).length;
      return { top: ex.circuitMinutes ? `${ex.circuitMinutes} min` : "Circuit", bottom: moves ? `${moves} move${moves === 1 ? "" : "s"}` : "Tap to log" };
    }
    const n = parseInt(ex.sets) || 0;
    const reps = ex.repsArr && ex.repsArr.length ? ex.repsArr : Array(n).fill(ex.reps);
    const parts = Array.from({ length: n }, (_, k) => {
      const r = (reps[k] || ex.reps || "").trim();
      const w = ((ex.weights && ex.weights.length ? ex.weights[k] : ex.weight) || "").trim();
      if (!r) return "";
      if (ex.timed) return ex.bodyweight || !w ? fmtTimedSec(r) : `${fmtTimedSec(r)}×${w}`;
      return ex.bodyweight || !w ? r : `${r}×${w}`;
    }).filter(Boolean);
    return { top: `${n} set${n === 1 ? "" : "s"}`, bottom: parts.join(" · ") || "Tap to log" };
  };

  function renderSuppCard(fav: any) {
                        const alreadyAdded = supplements.some(s => s.name.toLowerCase() === fav.name.toLowerCase());
                        return (
                          <div key={fav.id} style={{ width: 96, flexShrink: 0, borderRadius: 12, background: alreadyAdded ? "rgba(46,125,84,0.12)" : "#111811", border: `1px solid ${alreadyAdded ? C.blue : "#1B231E"}`, overflow: "hidden" }}>
                            <div
                              role="button"
                              onClick={() => {
                                if (alreadyAdded) return;
                                {
                                  if ((fav as any).is_stack && Array.isArray((fav as any).items)) {
                                    // A stack: one tap logs every item, each carrying its own
                                    // saved facts when that item is also an individual favorite.
                                    const additions = ((fav as any).items as any[])
                                      .filter(it => !supplements.some(s2 => s2.name.toLowerCase() === String(it.name).toLowerCase()))
                                      .map(it => {
                                        const src = suppFavorites.find(f2 => f2.name.toLowerCase() === String(it.name).toLowerCase());
                                        return { name: it.name, photo_url: it.photo_url || src?.photo_url || null, favId: src?.id, favCount: src?.use_count, ingredients: (src as any)?.ingredients || null, serving_size: (src as any)?.serving_size || null };
                                      });
                                    setSupplements(arr => [...arr, ...additions]);
                                    bumpSupplementUse(fav.id, fav.use_count);
                                  } else {
                                    setSupplements(arr => [...arr, { name: fav.name, photo_url: fav.photo_url || null, favId: fav.id, favCount: fav.use_count, ingredients: (fav as any).ingredients || null, serving_size: (fav as any).serving_size || null }]);
                                  }
                                }
                              }}
                              style={{ cursor: alreadyAdded ? "default" : "pointer", textAlign: "left", width: "100%" }}>
                              <div style={{ position: "relative", width: "100%", height: 60, background: fav.photo_url ? "#000" : "linear-gradient(135deg,#12291D,#1E5B3F)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                                {fav.photo_url
                                  ? <img src={fav.photo_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                                  : <span style={{ fontSize: 22 }}>💊</span>}
                                <span style={{ position: "absolute", top: 4, right: 4, width: 20, height: 20, borderRadius: "50%", background: alreadyAdded ? "#1B231E" : "#1F5F3F", color: alreadyAdded ? "#4A9D6E" : "#fff", fontSize: alreadyAdded ? 12 : 14, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 1, boxShadow: "0 1px 4px rgba(0,0,0,0.4)" }}>{alreadyAdded ? "✓" : "+"}</span>
                                {!(fav as any).is_stack && (
                                  <button
                                    onClick={(e) => { e.stopPropagation(); e.preventDefault(); setFactsEditFor(fav); }}
                                    aria-label={`Edit supplement facts for ${fav.name}`} title="Supplement facts"
                                    style={{ position: "absolute", bottom: 4, right: 4, width: 18, height: 18, borderRadius: "50%", border: "none", background: "rgba(0,0,0,0.55)", color: "#4A9D6E", fontSize: 10, lineHeight: 1, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>✏️</button>
                                )}
                                <button
                                  onClick={async (e) => { e.stopPropagation(); e.preventDefault(); await deleteSavedSupplement(fav.id); setSuppFavRefresh(k => k + 1); }}
                                  aria-label={`Remove ${fav.name} from favorites`} title="Remove from favorites"
                                  style={{ position: "absolute", top: 4, left: 4, width: 18, height: 18, borderRadius: "50%", border: "none", background: "rgba(0,0,0,0.55)", color: "#D1D5DB", fontSize: 12, lineHeight: 1, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>×</button>
                              </div>
                              <div style={{ padding: "6px 8px 7px" }}>
                                <div style={{ fontSize: 11, fontWeight: 800, color: C.text, lineHeight: 1.25, height: 28, overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
                                  {fav.name}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
  }

  return (
    <div style={{ background: C.bg, minHeight: "100vh", paddingBottom: 100 }}>
      {/* ── AI Plan picker modal ──
          Shows a list of all training days from the saved AI plan. User
          taps a day → its exercises auto-populate the post form. */}
      {showPlanPicker && aiPlan && (
        <div onClick={() => setShowPlanPicker(false)}
          style={{ position:"fixed", inset:0, zIndex:9999, background:"rgba(0,0,0,0.75)",
            display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
          <div onClick={e => e.stopPropagation()}
            style={{
              background:"#161D19", borderRadius:20, padding:"20px 20px 16px",
              maxWidth:480, width:"100%", maxHeight:"80vh", overflowY:"auto",
              border:"1.5px solid #1B231E",
            }}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:14 }}>
              <div>
                <div style={{ fontSize:18, fontWeight:900, color:"#F0F0F0" }}>📋 Pick a workout day</div>
                <div style={{ fontSize:12, color:"#9CA3AF", marginTop:2 }}>
                  From your {aiPlan.splitName || "AI Plan"} · {aiPlan.goal} · {aiPlan.level}
                </div>
              </div>
              <button onClick={() => setShowPlanPicker(false)}
                style={{ background:"none", border:"none", color:"#9CA3AF", fontSize:24, cursor:"pointer", padding:0, lineHeight:1 }}>×</button>
            </div>

            <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
              {(aiPlan.days || []).map((day: any, i: number) => (
                <button key={i} onClick={() => importPlanDay(day)}
                  style={{
                    width:"100%", textAlign:"left",
                    padding:"12px 14px", borderRadius:12,
                    background:"rgba(46,125,84,0.10)",
                    border:"1.5px solid rgba(46,125,84,0.35)",
                    color:"#F0F0F0", cursor:"pointer",
                    transition:"all 0.15s",
                  }}
                  onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.background = "rgba(46,125,84,0.20)"; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.background = "rgba(46,125,84,0.10)"; }}
                >
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"baseline", gap:8, marginBottom:4 }}>
                    <span style={{ fontSize:14, fontWeight:800, color:"#F0F0F0" }}>
                      Day {day.dayNum} · {day.label}
                    </span>
                    <span style={{ fontSize:11, color:"#4A9D6E", fontWeight:700, flexShrink:0 }}>
                      {day.estimatedMinutes}m
                    </span>
                  </div>
                  <div style={{ fontSize:12, color:"#9CA3AF", marginBottom:6 }}>{day.focus}</div>
                  <div style={{ fontSize:11, color:"#6B7280" }}>
                    {(day.exercises || []).length} exercise{(day.exercises || []).length === 1 ? "" : "s"}
                    {(day.exercises || []).slice(0, 3).length > 0 && (
                      <span> · {(day.exercises || []).slice(0, 3).map((ex: any) => ex.name).join(", ")}
                        {(day.exercises || []).length > 3 ? "…" : ""}
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>

            <div style={{ marginTop:14, padding:"10px 12px", background:"rgba(74,222,128,0.08)", border:"1px solid rgba(74,222,128,0.25)", borderRadius:10 }}>
              <div style={{ fontSize:11, color:"#9CA3AF", lineHeight:1.5 }}>
                💡 The exercises load with AI's suggested sets and reps. Add your actual weights and unmark anything you skipped.
              </div>
            </div>
          </div>
        </div>
      )}

      <style jsx global>{`
        .post-layout { display: flex; min-height: 100vh; justify-content: center; }
        .post-sidebar { display: none !important; }
        .post-mobile-header { display: none !important; }
        .post-main { flex: 1; max-width: 760px; }
        .funnel-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .funnel-box { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
          text-align: center; border-radius: 20px; padding: 18px 12px; cursor: pointer; min-height: 132px; width: 100%;
          transition: transform 0.12s ease, box-shadow 0.12s ease; -webkit-tap-highlight-color: transparent; }
        .funnel-box:active { transform: scale(0.98); }
        .funnel-box:hover { box-shadow: 0 6px 22px rgba(46,125,84,0.18); }
        .funnel-wide { min-height: 96px; }
        .ex-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
        @media (max-width: 640px) { .ex-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
        .ex-box { aspect-ratio: 1 / 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; justify-content: flex-start; gap: 4px;
          padding: 12px; border-radius: 16px; border: 1.5px solid ${C.greenMid}; background: #0D0D0D; color: ${C.text}; text-align: left; cursor: pointer;
          overflow: hidden; transition: transform .12s ease, border-color .15s ease; -webkit-tap-highlight-color: transparent; }
        .ex-box:hover { border-color: ${C.blue}; }
        .ex-box:active { transform: scale(0.97); }
        .ex-box-name { font-weight: 800; font-size: 14px; line-height: 1.25; width: 100%; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-top: 2px; }
        .ex-box-sub { font-size: 11.5px; color: ${C.sub}; line-height: 1.35; width: 100%; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; margin-top: auto; }
        .ex-box-add { align-items: center; justify-content: center; border-style: dashed; border-color: ${C.blue}; background: ${C.greenLight}; color: ${"#4A9D6E"}; }
        @media (min-width: 768px) {
          .post-sidebar {
            display: flex;
            flex-direction: column;
            width: 220px;
            flex-shrink: 0;
            background: #0D0D0D;
            border-right: 2px solid #1B231E;
            padding: 32px 16px;
            position: sticky;
            top: 0;
            height: 100vh;
            overflow-y: auto;
          }
          .post-main { padding: 32px 40px; max-width: 800px; }
          .post-mobile-header { display: none !important; }
          .post-mobile-tabs { display: none !important; }
        }
        @media (max-width: 767px) {
          .post-sidebar { display: none !important; }
        }
      `}</style>

      {/* Mobile header — safe-top pushes below the iPhone notch/Dynamic Island */}
      <div className="post-mobile-header safe-top" style={{ background: C.white, borderBottom: `2px solid ${C.greenMid}`, padding: "0 20px 0" }}>
        <div style={{ fontWeight: 900, fontSize: 22, color: C.text, marginBottom: 14 }}>
          {mainMode === "log" ? "📋 Log Activity" : "📢 Share to Feed"}
        </div>
        <div style={{ display: "flex", borderRadius: 14, overflow: "hidden", border: `2px solid ${C.greenMid}`, marginBottom: 10, background: C.greenLight }}>
          {(["log", "feed"] as MainMode[]).map(m => (
            <button key={m} onClick={() => setMainMode(m)} style={{
              flex: 1, padding: "11px 0", fontWeight: 800, fontSize: 13, border: "none", cursor: "pointer",
              background: mainMode === m ? `linear-gradient(135deg,${C.blue},#4A9D6E)` : "transparent",
              color: mainMode === m ? "#fff" : C.sub, transition: "all 0.2s",
            }}>
              {m === "log" ? "📋 Log Activity" : "📢 Share to Feed"}
            </button>
          ))}
        </div>
        {mainMode === "log" && (
          <div className="post-mobile-tabs" style={{ display: "flex", gap: 4 }}>
            {TAB_DEFS.map(t => (
              <button key={t.key} onClick={() => setLogTab(t.key)} style={{
                padding: "10px 14px", borderRadius: "12px 12px 0 0", border: "none",
                fontWeight: 800, fontSize: 13, cursor: "pointer",
                background: logTab === t.key ? t.color : "transparent",
                color: logTab === t.key ? "#fff" : C.sub,
              }}>
                {t.icon} {t.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="post-layout">

        {/* -- Desktop sidebar -- */}
        <div className="post-sidebar">
          <div style={{ marginBottom: 24 }}><LiveleeLogo height={22} /></div>

          {/* Mode toggle */}
          <div style={{ marginBottom: 28 }}>
            <div style={{ fontSize: 10, fontWeight: 800, color: C.sub, textTransform: "uppercase", letterSpacing: 1, marginBottom: 10 }}>Mode</div>
            {(["log", "feed"] as MainMode[]).map(m => (
              <button key={m} onClick={() => setMainMode(m)} style={{
                width: "100%", padding: "12px 14px", borderRadius: 14, border: "none", cursor: "pointer",
                marginBottom: 6, textAlign: "left", fontWeight: 800, fontSize: 14,
                background: mainMode === m ? `linear-gradient(135deg,${C.blue},#4A9D6E)` : "#111811",
                color: mainMode === m ? "#fff" : C.sub,
                transition: "all 0.15s",
              }}>
                {m === "log" ? "📋 Log Activity" : "📢 Share to Feed"}
              </button>
            ))}
          </div>

          {/* Log sub-tabs · only when in log mode */}
          {mainMode === "log" && (
            <div>
              <div style={{ fontSize: 10, fontWeight: 800, color: C.sub, textTransform: "uppercase", letterSpacing: 1, marginBottom: 10 }}>Activity Type</div>
              {TAB_DEFS.map(t => (
                <button key={t.key} onClick={() => setLogTab(t.key)} style={{
                  width: "100%", padding: "16px 18px", borderRadius: 16, border: "none", cursor: "pointer",
                  marginBottom: 8, textAlign: "left", fontWeight: 800, fontSize: 16,
                  background: logTab === t.key ? t.color : "#111811",
                  color: logTab === t.key ? "#fff" : C.sub,
                  transition: "all 0.15s",
                  boxShadow: logTab === t.key ? `0 4px 16px ${t.color}40` : "none",
                }}>
                  <span style={{ fontSize: 22, marginRight: 10 }}>{t.icon}</span>
                  {t.label}
                </button>
              ))}
            </div>
          )}

          {/* Privacy note on sidebar */}
          <div style={{ marginTop: "auto", paddingTop: 24, borderTop: `1px solid ${C.greenMid}`, fontSize: 11, color: C.sub, lineHeight: 1.5 }}>
            {mainMode === "log"
              ? "🌐 Public by default · visible on your profile. Toggle private per-entry."
              : "📢 Posted to your followers' feed."}
          </div>
        </div>

        {/* -- Main content -- */}
        <div className="post-main" style={{ padding: "calc(var(--safe-top) + 18px) 18px 24px" }}>
        {funnel === "home" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontWeight: 900, fontSize: 24, color: C.text, margin: "4px 2px 6px" }}>What are you logging?</div>
            {([
              { k: "workout", e: "💪", t: "Workout", s: "Lifting, cardio, abs & calisthenics" },
              { k: "nutrition", e: "🥗", t: "Meal", s: "Meals & supplements" },
              { k: "wellness", e: "🧘", t: "Wellness", s: "Recovery, mind & stress, body work, fasting" },
              { k: "feed", e: "📢", t: "Post to feed", s: "Share photos & videos with followers" },
            ] as const).map(b => (
              <button key={b.k} onClick={() => openFunnelTab(b.k)} className="funnel-box"
                style={{ border: `2px solid ${C.greenMid}`, background: C.white, flexDirection: "row", justifyContent: "flex-start", gap: 16, padding: "22px 20px", minHeight: 104, textAlign: "left" }}>
                <span style={{ fontSize: 34, width: 44, textAlign: "center" }}>{b.e}</span>
                <span style={{ display: "flex", flexDirection: "column", gap: 3, flex: 1, minWidth: 0 }}>
                  <span style={{ fontWeight: 900, fontSize: 19, color: C.text }}>{b.t}</span>
                  <span style={{ fontSize: 13, color: C.sub, fontWeight: 600 }}>{b.s}</span>
                </span>
                <span style={{ color: "#4A9D6E", fontSize: 26, fontWeight: 300 }}>›</span>
              </button>
            ))}
          </div>
        ) : funnel === "workoutChoice" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <button onClick={() => setFunnel("home")} style={{ alignSelf: "flex-start", background: "none", border: "none", color: "#4A9D6E", fontWeight: 800, fontSize: 15, cursor: "pointer", padding: "6px 0" }}>‹ Back</button>
            <div style={{ fontWeight: 900, fontSize: 24, color: C.text, margin: "0 2px 6px" }}>💪 Workout</div>
            <div className="funnel-grid">
              <button onClick={openAddPicker} className="funnel-box" style={{ border: `2px solid ${C.greenMid}`, background: C.white, minHeight: 170 }}>
                <span style={{ fontSize: 34 }}>➕</span>
                <span style={{ fontWeight: 900, fontSize: 17, color: C.text }}>Add to workout</span>
                <span style={{ fontSize: 12, color: C.sub, fontWeight: 600 }}>Today's or yesterday's</span>
              </button>
              <button onClick={() => startNewWorkout()} className="funnel-box" style={{ border: "none", background: `linear-gradient(135deg,${C.blue},#4A9D6E)`, minHeight: 170 }}>
                <span style={{ fontSize: 34 }}>🆕</span>
                <span style={{ fontWeight: 900, fontSize: 17, color: "#fff" }}>New workout</span>
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.85)", fontWeight: 600 }}>Start fresh</span>
              </button>
            </div>
            {hkAvail && (
              <button onClick={syncAppleHealth} disabled={hkSync.busy} className="funnel-box funnel-wide"
                style={{ border: "2px solid rgba(244,114,182,0.55)", background: "rgba(244,114,182,0.08)", cursor: hkSync.busy ? "wait" : "pointer" }}>
                <span style={{ fontSize: 24 }}>{hkSync.busy ? "⏳" : "❤️"}</span>
                <span style={{ fontWeight: 900, fontSize: 16, color: C.text }}>{hkSync.busy ? "Syncing…" : "Sync Apple Health"}</span>
                <span style={{ fontSize: 12, fontWeight: 700, color: hkSync.msg ? (hkSync.ok ? "#4A9D6E" : "#F87171") : C.sub }}>
                  {hkSync.msg || "Pull in workouts from your Watch, Orangetheory & other apps"}
                </span>
              </button>
            )}
            {addPickOpen && (
              <div onClick={() => setAddPickOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 9000, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
                <div onClick={e => e.stopPropagation()} style={{ background: "#111811", borderRadius: 22, padding: 20, width: "100%", maxWidth: 400, border: `2px solid ${C.greenMid}` }}>
                  <div style={{ fontWeight: 900, fontSize: 18, color: C.text, marginBottom: 4 }}>Add to which workout?</div>
                  <div style={{ fontSize: 13, color: C.sub, marginBottom: 16 }}>Pick the workout you want to add onto.</div>
                  {!recentWorkouts ? (
                    <div style={{ padding: "20px 0", textAlign: "center", color: C.sub, fontSize: 13 }}>Loading…</div>
                  ) : (["today", "yesterday"] as const).map(w => {
                    const r = recentWorkouts[w];
                    return (
                      <button key={w} disabled={!r} onClick={() => addToWorkout(w)}
                        style={{ width: "100%", textAlign: "left", marginBottom: 10, padding: "14px 16px", borderRadius: 14, border: `2px solid ${r ? C.blue : C.greenMid}`, background: r ? "rgba(46,125,84,0.10)" : "transparent", cursor: r ? "pointer" : "not-allowed", opacity: r ? 1 : 0.55 }}>
                        <div style={{ fontWeight: 900, fontSize: 15, color: C.text }}>{w === "today" ? "Today's workout" : "Yesterday's workout"}</div>
                        <div style={{ fontSize: 12, color: r ? "#4A9D6E" : C.sub, fontWeight: 700, marginTop: 2 }}>{r ? r.type : "Nothing logged"}</div>
                      </button>
                    );
                  })}
                  <button onClick={() => setAddPickOpen(false)} style={{ width: "100%", marginTop: 4, padding: "11px 0", borderRadius: 12, border: "none", background: "transparent", color: C.sub, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        ) : funnel === "muscles" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <button onClick={() => setFunnel("workoutChoice")} style={{ background: "none", border: "none", color: "#4A9D6E", fontWeight: 800, fontSize: 15, cursor: "pointer", padding: "6px 0" }}>‹ Back</button>
              <button onClick={() => { setMuscleGroups([]); setFunnel("form"); }} style={{ background: "none", border: "none", color: "#4A9D6E", fontWeight: 800, fontSize: 15, cursor: "pointer", padding: "6px 0" }}>Skip</button>
            </div>
            <div>
              <div style={{ fontWeight: 900, fontSize: 24, color: C.text, lineHeight: 1.2, margin: "0 2px" }}>What are you training today? 💪</div>
              <div style={{ fontSize: 13, color: C.sub, fontWeight: 700, margin: "6px 2px 0" }}>Pick everything you&apos;re hitting. This is what your profile stats count.</div>
            </div>
            <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 1, color: C.sub, textTransform: "uppercase", marginTop: 4 }}>Muscle groups</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
              {MUSCLE_GROUPS.map(g => {
                const on = muscleGroups.includes(g.k);
                return (
                  <button key={g.k} onClick={() => setMuscleGroups(m => on ? m.filter(x => x !== g.k) : [...m, g.k])}
                    style={{ padding: "14px 6px", borderRadius: 14, border: `1.5px solid ${on ? "#4A9D6E" : C.greenMid}`, background: on ? C.blue : "#111", color: on ? "#fff" : C.text, fontWeight: 800, fontSize: 14, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                    <span style={{ fontSize: 20 }} aria-hidden="true">{g.e}</span>{g.k}
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 1, color: C.sub, textTransform: "uppercase", marginTop: 4 }}>Quick picks</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {MUSCLE_QUICK_PICKS.map(q => (
                <button key={q.label} onClick={() => setMuscleGroups(q.groups)}
                  style={{ padding: "8px 14px", borderRadius: 999, border: `1.5px solid ${C.greenMid}`, background: "#111", color: C.text, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>{q.label}</button>
              ))}
            </div>
            <div style={{ background: C.greenLight, border: `1.5px solid ${C.greenMid}`, borderRadius: 16, padding: 14, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span style={{ fontWeight: 800, color: C.text, fontSize: 14 }}>Today: <span style={{ color: "#4A9D6E" }}>{muscleGroups.length ? muscleGroups.join(" + ") : "Nothing picked yet"}</span></span>
              {lastMuscles && <span style={{ fontSize: 12, color: C.sub, fontWeight: 700 }}>Last time: {lastMuscles.join(" + ")}</span>}
            </div>
            <button onClick={() => { setFunnel("form"); if (muscleGroups.length === 1 && muscleGroups[0] === "Cardio") openWoSection("cardio"); }} disabled={muscleGroups.length === 0}
              style={{ marginTop: 4, padding: 15, borderRadius: 14, border: "none", background: muscleGroups.length ? "linear-gradient(135deg,#1F5F3F,#4A9D6E)" : C.greenMid, color: muscleGroups.length ? "#fff" : C.sub, fontWeight: 900, fontSize: 16, cursor: muscleGroups.length ? "pointer" : "not-allowed" }}>
              Continue to workout →
            </button>
          </div>
        ) : (<>
        {/* Back bar — workout sections go back to the workout boxes; everything else to the home boxes. */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
          <button onClick={() => {
              if (mainMode === "log" && logTab === "workout" && woSection && openEx !== null) { closeExercise(); return; }
              if (mainMode === "log" && logTab === "workout" && woSection) setWoSection(null);
              else if (mainMode === "log" && logTab === "workout") setFunnel(todayLogId ? "workoutChoice" : "muscles");
              else if (mainMode === "log" && logTab === "nutrition" && nutMeal) closeMeal();
              else if (mainMode === "log" && logTab === "nutrition" && nutSection) setNutSection(null);
              else if (mainMode === "log" && logTab === "wellness" && wlSection) setWlSection(null);
              else setFunnel("home");
              if (typeof window !== "undefined") window.scrollTo(0, 0);
            }}
            style={{ background: "none", border: "none", color: "#4A9D6E", fontWeight: 800, fontSize: 15, cursor: "pointer", padding: "6px 0" }}>
            ‹ {mainMode === "log" && logTab === "workout" && woSection ? (openEx !== null ? "Exercises" : "Workout")
              : mainMode === "log" && logTab === "nutrition" && nutMeal ? "Meals"
              : mainMode === "log" && logTab === "nutrition" && nutSection ? "Meal"
              : mainMode === "log" && logTab === "wellness" && wlSection ? "Wellness" : "Back"}
          </button>
          <div style={{ flex: 1, textAlign: "center", fontWeight: 900, fontSize: 18, color: C.text, marginRight: 60 }}>
            {mainMode === "feed" ? "📢 Post to feed"
              : logTab === "nutrition" ? (nutMeal ? `${MEAL_EMOJI[nutMeal] || "🍽️"} ${nutMeal}` : nutSection === "meals" ? "🍽️ Meals" : nutSection === "supplements" ? "💊 Supplements" : "🥗 Meal")
              : logTab === "wellness" ? (wlSection === "extras" ? "📸 Photo & friends" : wlSection ? (() => { const c = WL_CATS.find(x => x.key === wlSection); return c ? `${c.emoji} ${c.label}` : "🧘 Wellness"; })() : "🧘 Wellness")
              : woSection === "lifting" ? "🏋️ Weight lifting"
              : woSection === "cardio" ? "🏃 Cardio"
              : woSection === "abs" ? "🔥 Ab work"
              : woSection === "calisthenics" ? "🤸 Calisthenics"
              : woSection === "tag" ? "📍 Tag location / partner"
              : todayLogId ? "✏️ Add to workout" : "🆕 New workout"}
          </div>
        </div>
        {mainMode === "log" ? (<>

          {/* --- WORKOUT TAB --- */}
          {logTab === "workout" && (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {woSection === null ? (() => {
              // ── NEW-WORKOUT HUB — the "boxes" screen. Each box opens its own
              // logging panel; "Save workout" saves right away.
              const lift = exercises.filter(e => exGroup(e) === "lifting");
              const abs = exercises.filter(e => exGroup(e) === "abs");
              const cali = exercises.filter(e => exGroup(e) === "calisthenics");
              const cardioDone = cardios.filter(c => c.durMin || c.durSec || c.distance || c.laps);
              const cardioMin = cardioDone.reduce((s, c) => s + (parseInt(c.durMin || "0") || 0), 0);
              const isOther = !["running","walking","biking","swimming","rowing","lifting"].includes(woCategory);
              const otherCat = isOther ? WORKOUT_CATEGORIES.find(c => c.id === woCategory) : null;
              const named = (n: number, w: string) => n === 0 ? "Tap to log" : `${n} ${w}${n === 1 ? "" : "s"}`;
              const tagCount = workoutTaggedUsers.length + taggedBusinesses.length;
              const box = (key: WoSection, emoji: string, title: string, sub: string, filled: boolean, wide = false) => (
                <button key={key} onClick={() => openWoSection(key)} className={"funnel-box" + (wide ? " funnel-wide" : "")}
                  style={{ border: `2px solid ${filled ? C.blue : C.greenMid}`, background: filled ? "rgba(46,125,84,0.10)" : C.white }}>
                  <span style={{ fontSize: wide ? 24 : 30 }}>{emoji}</span>
                  <span style={{ fontWeight: 900, fontSize: 16, color: C.text }}>{title}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: filled ? "#4A9D6E" : C.sub }}>{sub}</span>
                </button>
              );
              return (<>
                {todayLogId && (
                  <div style={{ background: "rgba(46,125,84,0.12)", borderRadius: 14, padding: "10px 14px", border: "1.5px solid rgba(46,125,84,0.4)", fontSize: 13, color: "#4A9D6E", fontWeight: 700 }}>
                    ✏️ Adding to {resumedLabel || "today's"} workout — saving updates that workout.
                  </div>
                )}
                {!todayLogId && lift.length === 0 && (
                  <AiWorkoutToday onStart={(d) => { importPlanDay(d); openWoSection("lifting"); }} />
                )}
                <div className="funnel-grid">
                  {box("lifting", "🏋️", "Weight lifting", named(lift.length, "exercise"), lift.length > 0)}
                  {box("cardio", "🏃", "Cardio", otherCat ? `${otherCat.emoji} ${otherCat.label}` : cardioDone.length ? `${cardioDone.length} logged${cardioMin ? ` · ${cardioMin} min` : ""}` : "Tap to log", cardioDone.length > 0 || !!otherCat)}
                  {box("abs", "🔥", "Ab work", named(abs.length, "exercise"), abs.length > 0)}
                  {box("calisthenics", "🤸", "Calisthenics", named(cali.length, "exercise"), cali.length > 0)}
                </div>
                {box("tag", "📍", "Tag location / partner", tagCount ? [...workoutTaggedUsers.map(u => (u as any).username ? "@" + (u as any).username : ((u as any).full_name || "")), ...taggedBusinesses.map(b => (b as any).full_name || (b as any).username || "")].filter(Boolean).join(", ") : "Gym, studio or workout partners", tagCount > 0, true)}
                <button type="button" onClick={() => setWoOutdoor(v => !v)}
                  style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderRadius: 18, cursor: "pointer", textAlign: "left",
                    border: `2px solid ${woOutdoor ? C.blue : C.greenMid}`, background: woOutdoor ? "rgba(46,125,84,0.10)" : C.white }}>
                  <span style={{ fontSize: 24 }}>🌳</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: "block", fontWeight: 900, fontSize: 16, color: C.text }}>Outdoors</span>
                    <span style={{ display: "block", fontSize: 12, fontWeight: 700, color: woOutdoor ? "#4A9D6E" : C.sub }}>Did this workout outside? Counts for outdoor challenges</span>
                  </span>
                  <span style={{ width: 44, height: 26, borderRadius: 99, background: woOutdoor ? "#4A9D6E" : "#3A4A40", position: "relative", flexShrink: 0, transition: "background .15s" }}>
                    <span style={{ position: "absolute", top: 3, left: woOutdoor ? 21 : 3, width: 20, height: 20, borderRadius: "50%", background: "#fff", transition: "left .15s" }} />
                  </span>
                </button>
                {woPhoto ? (
                  <div className="funnel-wide" style={{ position: "relative", borderRadius: 18, overflow: "hidden", border: `2px solid ${C.blue}` }}>
                    <img src={woPhoto} alt="" style={{ width: "100%", height: 180, objectFit: "cover", display: "block" }} />
                    <div style={{ position: "absolute", top: 10, right: 10, display: "flex", gap: 8 }}>
                      <label style={{ padding: "7px 12px", borderRadius: 10, background: "rgba(0,0,0,0.65)", color: "#fff", fontWeight: 800, fontSize: 12, cursor: "pointer" }}>
                        Change
                        <input type="file" accept="image/*" style={{ display: "none" }} onChange={e => loadPhoto(e, setWoPhoto)} />
                      </label>
                      <button type="button" onClick={() => setWoPhoto(null)} style={{ padding: "7px 12px", borderRadius: 10, border: "none", background: "rgba(0,0,0,0.65)", color: "#fff", fontWeight: 800, fontSize: 12, cursor: "pointer" }}>Remove</button>
                    </div>
                  </div>
                ) : (
                  <label className="funnel-box funnel-wide" style={{ border: `2px dashed ${C.greenMid}`, background: C.white, cursor: "pointer" }}>
                    <span style={{ fontSize: 24 }}>📷</span>
                    <span style={{ fontWeight: 900, fontSize: 16, color: C.text }}>Add photo</span>
                    <span style={{ fontSize: 12, fontWeight: 700, color: C.sub }}>Shows on your activity card</span>
                    <input type="file" accept="image/*" style={{ display: "none" }} onChange={e => loadPhoto(e, setWoPhoto)} />
                  </label>
                )}
                <PlaylistField value={woPlaylist} onChange={setWoPlaylist} boxStyle={{ borderColor: C.greenMid, background: C.white }} />
                <SaveErrorBanner />
                <PrivacyToggle />
                <button onClick={handleSave} disabled={loading}
                  style={{ width: "100%", padding: "18px 0", borderRadius: 18, border: "none", background: loading ? C.greenMid : `linear-gradient(135deg,${C.blue},#4A9D6E)`, color: "#fff", fontWeight: 900, fontSize: 17, cursor: loading ? "not-allowed" : "pointer" }}>
                  {loading ? "Saving..." : "💾 Save workout & close"}
                </button>
              </>);
            })() : (<>

              {woSection === "lifting" && openEx === null && (<>
              {loadedPlanLabel && <AiWorkoutToday during onStart={() => {}} onApply={applyCoachExercises} />}
              {loadedPlanLabel && (
                <div style={{
                  background: "linear-gradient(135deg, rgba(46,125,84,0.18), rgba(74,222,128,0.10))",
                  borderRadius: 14, padding: "10px 14px",
                  border: "1.5px solid rgba(46,125,84,0.4)",
                  marginBottom: 10,
                  display: "flex", alignItems: "center", gap: 10,
                }}>
                  <div style={{ fontSize: 18 }}>📋</div>
                  <div style={{ flex: 1, fontSize: 12, color: "#4A9D6E", fontWeight: 700 }}>
                    From your AI Plan: <span style={{ color: "#F0F0F0" }}>{loadedPlanLabel}</span>
                  </div>
                  <button onClick={() => setLoadedPlanLabel(null)}
                    style={{ background: "none", border: "none", color: "#9CA3AF", fontSize: 18, cursor: "pointer", padding: 0, lineHeight: 1 }}>
                    ×
                  </button>
                </div>
              )}
                {aiPlan && (
                  <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  {/* "Use AI Plan" button — only shown if a plan was generated.
                      Opens a picker so the user can choose which training day
                      to import as a starting point. */}
                  {aiPlan && (
                    <button onClick={() => setShowPlanPicker(true)}
                      style={{
                        fontSize: 12, fontWeight: 800,
                        padding: "7px 14px", borderRadius: 99,
                        background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)",
                        border: "none", color: "#fff",
                        cursor: "pointer",
                        display: "flex", alignItems: "center", gap: 6,
                      }}>
                      📋 Use AI Plan
                    </button>
                  )}
                  </div>
                )}
              </>)}

              {(woSection === "lifting" || woSection === "abs" || woSection === "calisthenics") && (
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                {openEx === null ? (<>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 14 }}>
                  <div style={{ fontWeight: 800, fontSize: 15, color: C.text }}>{woSection === "abs" ? "🔥 Ab work" : woSection === "calisthenics" ? "🤸 Calisthenics" : "🏋️ Exercises"}</div>
                  {secExercises.length > 0 && <div style={{ fontSize: 12, color: C.sub, fontWeight: 600 }}>Tap a box to edit</div>}
                </div>
                <div className="ex-grid">
                  {exercises.map((ex, i) => {
                    if (exGroup(ex) !== woSection) return null;
                    const sm = exSummary(ex);
                    return (
                      <button key={i} onClick={() => { setOpenEx(i); if (typeof window !== "undefined") window.scrollTo(0, 0); }} className="ex-box">
                        <span style={{ fontSize: 20 }} aria-hidden="true">{ex.isCircuit ? "🔥" : woSection === "calisthenics" ? "🤸" : woSection === "abs" ? "💪" : "🏋️"}</span>
                        <span className="ex-box-name">{ex.name.trim() || "New exercise"}</span>
                        <span style={{ fontSize: 12, fontWeight: 800, color: "#4A9D6E" }}>{sm.top}</span>
                        <span className="ex-box-sub">{sm.bottom}</span>
                      </button>
                    );
                  })}
                  <button onClick={() => addExercise(false)} className="ex-box ex-box-add">
                    <span style={{ fontSize: 26, lineHeight: 1 }}>＋</span>
                    <span style={{ fontWeight: 800, fontSize: 13 }}>Add exercise</span>
                  </button>
                  {woSection === "abs" && (
                    <button onClick={() => addExercise(true)} className="ex-box ex-box-add">
                      <span style={{ fontSize: 24, lineHeight: 1 }}>🔥</span>
                      <span style={{ fontWeight: 800, fontSize: 13 }}>Add ab circuit</span>
                    </button>
                  )}
                </div>
                </>) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  {exercises.map((ex, i) => {
                    if (i !== openEx) return null;
                    const numSets = parseInt(ex.sets) || 1;
                    const prev = prevSessions[ex.name];
                    // Ab/finisher circuit: a compact card with an editable name, a
                    // minutes input, and an optional list of individual moves —
                    // instead of the full sets/reps/weight grid.
                    if (ex.isCircuit) {
                      return (
                        <div key={i} style={{ background: "#0D0D0D", borderRadius: 16, padding: 14, border: `1px solid ${C.greenMid}` }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                            <span style={{ fontSize: 18 }} aria-hidden="true">🔥</span>
                            <input
                              style={{ ...iStyle, flex: 1 }}
                              placeholder="Circuit name (e.g. Ab circuit)"
                              value={ex.name}
                              onChange={e => setExercises(exs => exs.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}
                            />
                            <button onClick={() => setExercises(exs => exs.filter((_, j) => j !== i))} aria-label="Remove circuit" title="Remove circuit"
                              style={{ width: 32, height: 32, borderRadius: "50%", border: "1px solid rgba(255,68,68,0.4)", background: "rgba(255,68,68,0.12)", color: "#FF6B6B", fontSize: 22, fontWeight: 800, lineHeight: 1, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>×</button>
                          </div>
                          {/* Duration */}
                          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                            <span style={{ fontSize: 13, fontWeight: 700, color: C.sub }}>Duration</span>
                            <input
                              style={{ ...iStyle, width: 90, textAlign: "center" }}
                              type="text" inputMode="numeric" placeholder="min"
                              value={ex.circuitMinutes || ""}
                              onChange={e => setExercises(exs => exs.map((x, j) => j === i ? { ...x, circuitMinutes: e.target.value.replace(/[^0-9]/g, "") } : x))}
                            />
                            <span style={{ fontSize: 13, color: C.sub }}>minutes</span>
                          </div>
                          {/* Optional individual moves */}
                          {(ex.circuitMoves || []).length > 0 && (
                            <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 10 }}>
                              {(ex.circuitMoves || []).map((mv, mi) => (
                                <div key={mi} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                  <span style={{ color: C.sub, fontSize: 13 }}>•</span>
                                  <input
                                    style={{ ...iStyle, flex: 1, fontSize: 13, padding: "7px 10px" }}
                                    placeholder="e.g. Hanging leg raises"
                                    value={mv}
                                    onChange={e => setExercises(exs => exs.map((x, j) => j === i ? { ...x, circuitMoves: (x.circuitMoves || []).map((m, k) => k === mi ? e.target.value : m) } : x))}
                                  />
                                  <button onClick={() => setExercises(exs => exs.map((x, j) => j === i ? { ...x, circuitMoves: (x.circuitMoves || []).filter((_, k) => k !== mi) } : x))} aria-label="Remove move"
                                    style={{ width: 28, height: 28, borderRadius: "50%", border: "1px solid rgba(255,68,68,0.4)", background: "rgba(255,68,68,0.12)", color: "#FF6B6B", fontSize: 18, fontWeight: 800, lineHeight: 1, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>×</button>
                                </div>
                              ))}
                            </div>
                          )}
                          <button onClick={() => setExercises(exs => exs.map((x, j) => j === i ? { ...x, circuitMoves: [...(x.circuitMoves || []), ""] } : x))}
                            style={{ fontSize: 12, fontWeight: 700, padding: "6px 12px", borderRadius: 20, border: `1.5px dashed ${C.greenMid}`, background: "transparent", color: C.sub, cursor: "pointer" }}>
                            + Add ab exercise (optional)
                          </button>
                        </div>
                      );
                    }
                    return (
                    <div key={i} style={{ background: "#0D0D0D", borderRadius: 16, padding: 14, border: `1px solid ${C.greenMid}` }}>
                      {/* Exercise name · search input */}
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                        <ExerciseSearchInput
                          value={ex.name}
                          style={iStyle}
                          history={Object.values(exerciseHistory).map(h => h.name)}
                          onChange={name => {
                            setExercises(exs => exs.map((x, j) => j === i ? { ...x, name } : x));
                            if (name.length >= 2) fetchPrevSession(name);
                          }}
                          onPick={name => { applyExerciseHistory(i, name); if (name.length >= 2) fetchPrevSession(name); }}
                        />
                        <button onClick={() => setExercises(exs => exs.filter((_, j) => j !== i))} aria-label="Remove exercise" title="Remove exercise"
                          style={{ width: 32, height: 32, borderRadius: "50%", border: "1px solid rgba(255,68,68,0.4)", background: "rgba(255,68,68,0.12)", color: "#FF6B6B", fontSize: 22, fontWeight: 800, lineHeight: 1, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>×</button>
                      </div>

                      {/* Previous session reference */}
                      {prev && (
                        <div style={{ background: "#111811", borderRadius: 10, padding: "7px 12px", marginBottom: 10, fontSize: 12, color: "#4A9D6E" }}>
                          <span style={{ fontWeight: 700 }}>Last time ({prev.date}): </span>
                          {prev.sets.map((s, si) => `${s.weight}lbs\u00d7${s.reps}`).join(' \u00b7 ')}
                        </div>
                      )}

                      {/* Sets row — single field. Reps and weight are both
                          per-set, captured in the rows below. */}
                      <div style={{ marginBottom: 10 }}>
                        <label style={{ fontSize: 10, fontWeight: 800, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Sets</label>
                        <input style={iStyle} type="text" inputMode="numeric" value={ex.sets} onChange={e => {
                          const newSets = e.target.value;
                          const n = parseInt(newSets) || 1;
                          setExercises(exs => exs.map((x, j) => {
                            if (j !== i) return x;
                            // Resize both per-set arrays to match the new set count.
                            // For each new slot we seed from the last filled value
                            // so a user adding a 4th set doesn't get an empty box.
                            const existingWeights = x.weights || [];
                            const existingReps = x.repsArr || [];
                            const lastFilledW = [...existingWeights].reverse().find(w => w !== '') || x.weight || '';
                            const lastFilledR = [...existingReps].reverse().find(r => r !== '') || x.reps || '';
                            const newWeights = Array(n).fill('').map((_, k) => existingWeights[k] ?? lastFilledW);
                            const newReps    = Array(n).fill('').map((_, k) => existingReps[k]    ?? lastFilledR);
                            return { ...x, sets: newSets, weights: newWeights, repsArr: newReps };
                          }));
                        }} />
                      </div>

                      {/* Bodyweight toggle — for exercises with no added weight
                          (push-ups, pull-ups, dips, air squats…). Hides the
                          weight inputs and records the exercise as bodyweight. */}
                      <button type="button"
                        onClick={() => setExercises(exs => exs.map((x, j) => j === i ? { ...x, bodyweight: !x.bodyweight } : x))}
                        style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", marginBottom: 10,
                          background: ex.bodyweight ? "rgba(46,125,84,0.15)" : "transparent",
                          border: `1.5px solid ${ex.bodyweight ? C.blue : C.greenMid}`, borderRadius: 10, padding: "8px 12px", cursor: "pointer" }}>
                        <span style={{ width: 18, height: 18, borderRadius: 5, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                          border: `2px solid ${ex.bodyweight ? C.blue : C.sub}`, background: ex.bodyweight ? C.blue : "transparent",
                          color: "#fff", fontSize: 12, fontWeight: 900, lineHeight: 1 }}>{ex.bodyweight ? "✓" : ""}</span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: ex.bodyweight ? "#4A9D6E" : C.sub }}>Bodyweight (no added weight)</span>
                      </button>
                      {/* Timed toggle — planks, carries, dead hangs, intervals:
                          measure sets in SECONDS instead of reps. Values live in
                          the same per-set slots; `timed` flags how to read them. */}
                      <button type="button"
                        onClick={() => setExercises(exs => exs.map((x, j) => j === i ? { ...x, timed: !x.timed } : x))}
                        style={{ display: "flex", alignItems: "center", gap: 8, width: "100%", marginBottom: 10,
                          background: ex.timed ? "rgba(46,125,84,0.15)" : "transparent",
                          border: `1.5px solid ${ex.timed ? C.blue : C.greenMid}`, borderRadius: 10, padding: "8px 12px", cursor: "pointer" }}>
                        <span style={{ width: 18, height: 18, borderRadius: 5, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center",
                          border: `2px solid ${ex.timed ? C.blue : C.sub}`, background: ex.timed ? C.blue : "transparent",
                          color: "#fff", fontSize: 12, fontWeight: 900, lineHeight: 1 }}>{ex.timed ? "✓" : ""}</span>
                        <span style={{ fontSize: 13, fontWeight: 700, color: ex.timed ? "#4A9D6E" : C.sub }}>⏱ Timed — track time instead of reps</span>
                      </button>

                      {/* Per-set rows — each set has its own reps + weight
                          inputs side-by-side, with quick +2.5/+5/+10 lb
                          buttons. Lets users log pyramid sets, drop sets,
                          warm-up sets etc. without losing detail. */}
                      <label style={{ fontSize: 10, fontWeight: 800, color: C.sub, display: "block", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.8 }}>{ex.timed ? (ex.bodyweight ? "Time per set (min : sec)" : "Time (min : sec) × Weight per set") : (ex.bodyweight ? "Reps (per set)" : "Reps × Weight (per set)")}</label>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {Array.from({ length: numSets }).map((_, s) => {
                          function updateW(delta: number) {
                            setExercises(exs => exs.map((x, j) => {
                              if (j !== i) return x;
                              const ws = [...(x.weights || Array(numSets).fill(''))];
                              // If this set is empty, start from the previous set's weight
                              const base = parseFloat(ws[s] !== '' ? ws[s] : (s > 0 ? ws[s - 1] : '0') || '0') || 0;
                              ws[s] = String(Math.max(0, base + delta));
                              return { ...x, weights: ws, weight: ws[0] };
                            }));
                          }
                          return (
                            <div key={s} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                              <span style={{ fontSize: 11, color: C.sub, fontWeight: 700, width: 24, flexShrink: 0 }}>S{s+1}</span>
                              {/* Reps for this specific set. Free-text but
                                  numeric keypad on mobile so it feels native. */}
                              {ex.timed ? (() => {
                                // Timed set: minutes + seconds, stored as total seconds
                                // in the same per-set slot (so 10 min = "600").
                                const t = splitTimedSec((ex.repsArr || [])[s]);
                                const setTime = (min: string, sec: string) => setExercises(exs => exs.map((x, j) => {
                                  if (j !== i) return x;
                                  const rs = [...(x.repsArr || Array(numSets).fill(''))];
                                  rs[s] = joinTimedSec(min, sec);
                                  return { ...x, repsArr: rs, reps: rs[0] || x.reps };
                                }));
                                const box = { ...iStyle, width: 52, padding: "7px 6px", fontSize: 13, textAlign: "center" as const, flexShrink: 0 };
                                return (
                                  <div style={{ display: "flex", alignItems: "center", gap: 4, flex: ex.bodyweight ? 1 : undefined, flexShrink: 0 }}>
                                    <input style={box} type="text" inputMode="numeric" placeholder="min" aria-label={`Set ${s + 1} minutes`}
                                      value={t.min} onChange={e => setTime(e.target.value, t.sec)} />
                                    <span style={{ fontSize: 13, color: C.sub, fontWeight: 800 }}>:</span>
                                    <input style={box} type="text" inputMode="numeric" placeholder="sec" aria-label={`Set ${s + 1} seconds`}
                                      value={t.sec} onChange={e => setTime(t.min, e.target.value)} />
                                  </div>
                                );
                              })() : (
                              <input
                                style={ex.bodyweight ? { ...iStyle, flex: 1, padding: "7px 10px", fontSize: 13 } : { ...iStyle, width: 56, padding: "7px 8px", fontSize: 13, textAlign: "center" as const, flexShrink: 0 }}
                                type="text" inputMode="numeric" placeholder="reps"
                                value={(ex.repsArr || [])[s] ?? ''}
                                onChange={e => setExercises(exs => exs.map((x, j) => {
                                  if (j !== i) return x;
                                  const rs = [...(x.repsArr || Array(numSets).fill(''))];
                                  rs[s] = e.target.value;
                                  // Mirror set-1 reps into the legacy `reps` field so
                                  // older code paths (PR detection, badges, exports)
                                  // still see a meaningful single value.
                                  return { ...x, repsArr: rs, reps: rs[0] || x.reps };
                                }))}
                              />
                              )}
                              {ex.bodyweight ? (
                                <span style={{ fontSize: 11, fontWeight: 800, color: C.sub, flexShrink: 0, padding: "0 6px" }}>bodyweight</span>
                              ) : (<>
                              <span style={{ fontSize: 12, color: C.sub, fontWeight: 700, flexShrink: 0 }}>×</span>
                              <input
                                style={{ ...iStyle, flex: 1, padding: "7px 10px", fontSize: 13 }}
                                type="text" inputMode="decimal" placeholder="lbs"
                                value={(ex.weights || [])[s] ?? ''}
                                onChange={e => setExercises(exs => exs.map((x, j) => {
                                  if (j !== i) return x;
                                  const ws = [...(x.weights || Array(numSets).fill(''))];
                                  ws[s] = e.target.value;
                                  return { ...x, weights: ws, weight: ws[0] };
                                }))}
                              />
                              {[2.5, 5, 10].map(d => (
                                <button key={d} onClick={() => updateW(d)}
                                  style={{ fontSize: 11, fontWeight: 800, padding: "5px 8px", borderRadius: 8, border: `1.5px solid ${C.greenMid}`, background: C.greenLight, color: "#4A9D6E", cursor: "pointer", flexShrink: 0 }}>
                                  +{d}
                                </button>
                              ))}
                              </>)}
                            </div>
                          );
                        })}
                      </div>

                      {/* Notes per exercise */}
                      <div style={{ marginTop: 10 }}>
                        <input
                          style={{ ...iStyle, fontSize: 12 }}
                          placeholder="Notes (optional)"
                          value={ex.notes || ''}
                          onChange={e => setExercises(exs => exs.map((x, j) => j === i ? { ...x, notes: e.target.value } : x))}
                        />
                      </div>
                    </div>
                    );
                  })}
                  </div>
                )}
              </div>
              )}

              {woSection === "lifting" && openEx === null && (<>
                  <div style={{ marginBottom: 4, padding: 14, borderRadius: 14, background: "rgba(46,125,84,0.08)", border: `1.5px solid ${C.blue}` }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#4A9D6E", marginBottom: 10 }}>🏋️ Lifting</div>
                    <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Duration <span style={{ color: C.sub, fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>(optional)</span></label>
                    <div style={{ display: "flex", gap: 6, alignItems: "center", maxWidth: 220 }}>
                      <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="numeric" placeholder="min" value={woDuration} onChange={e => setWoDuration(e.target.value.replace(/[^0-9]/g, ""))} />
                      <span style={{ color: C.sub, fontWeight: 800, fontSize: 16 }}>:</span>
                      <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="numeric" placeholder="sec" value={woDurationSec} onChange={e => setWoDurationSec(clampSecInput(e.target.value))} />
                    </div>
                    {autoLiftMin && !woDuration && !woDurationSec ? (
                      <div style={{ fontSize: 12, color: "#4A9D6E", fontWeight: 700, marginTop: 8 }}>⏱ Auto-tracked: {autoLiftMin} min ({autoLiftRange}). Leave blank to use this.</div>
                    ) : (
                      <div style={{ fontSize: 11, color: C.sub, marginTop: 8 }}>Leave blank and we&apos;ll time it from your first lift to your last</div>
                    )}
                  </div>
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 14 }}>📋 Templates</div>
                <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
                  {/* Load template dropdown */}
                  <div style={{ position: "relative", flex: 1, minWidth: 160 }}>
                    <button
                      onClick={() => { fetchTemplates(); setTemplateDropdownOpen(o => !o); }}
                      style={{ width: "100%", padding: "10px 14px", borderRadius: 12, border: `1.5px solid ${C.blue}`, background: C.greenLight, color: "#4A9D6E", fontWeight: 700, fontSize: 13, cursor: "pointer", textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "center" }}
                    >
                      <span>📋 Load Template</span>
                      <span style={{ fontSize: 10 }}>{templateDropdownOpen ? "▲" : "▼"}</span>
                    </button>
                    {templateDropdownOpen && (
                      <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 999, background: "#111811", border: "1.5px solid #1F5F3F", borderRadius: 12, boxShadow: "0 8px 32px rgba(46,125,84,0.25)", overflow: "hidden", marginTop: 4, maxHeight: 360, overflowY: "auto" }}>
                        {templates.length === 0 ? (
                          <div style={{ padding: "14px 16px", fontSize: 13, color: C.sub, textAlign: "center" }}>No templates yet.<br/>Tap "🔨 Build Template" to create one.</div>
                        ) : templates.map((tpl, i) => {
                          // V2 templates carry `days` (multi-day) + `cover_emoji`
                          // + `description`. Legacy templates only have
                          // `exercises`. Surface whichever is richer so a
                          // user upgrading mid-flight gets a sensible label.
                          const dayCount = Array.isArray(tpl.days) ? tpl.days.length : 0;
                          const totalExs = Array.isArray(tpl.days) && dayCount > 0
                            ? tpl.days.reduce((sum: number, d: any) => sum + (d.exercises?.length || 0), 0)
                            : tpl.exercises.length;
                          const subtitle = dayCount > 1
                            ? `${dayCount} days · ${totalExs} exercises`
                            : `${totalExs} exercise${totalExs !== 1 ? "s" : ""}`;
                          // Multi-day templates expand inline to show
                          // Day 1 / Day 2 / Day 3 buttons. Single-day
                          // ones tap-to-load (no extra step).
                          const isMultiDay = dayCount > 1;
                          const isExpanded = expandedTemplateId === tpl.id;
                          return (
                            <div key={tpl.id} style={{ borderBottom: i < templates.length - 1 ? "1px solid #1B231E" : "none" }}>
                              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 14px", gap: 10 }}>
                                <button
                                  onMouseDown={() => {
                                    if (isMultiDay) {
                                      // Toggle the inline day picker. Don't
                                      // load anything yet — the user picks
                                      // which day they want.
                                      setExpandedTemplateId(isExpanded ? null : tpl.id);
                                    } else {
                                      loadTemplate(tpl);
                                    }
                                  }}
                                  style={{ flex: 1, textAlign: "left", background: "transparent", border: "none", cursor: "pointer", padding: 0, display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}
                                >
                                  <div style={{
                                    width: 32, height: 32, borderRadius: 8,
                                    background: "rgba(46,125,84,0.18)",
                                    display: "flex", alignItems: "center", justifyContent: "center",
                                    fontSize: 16, flexShrink: 0,
                                  }}>
                                    {tpl.cover_emoji || "📋"}
                                  </div>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontWeight: 700, fontSize: 13, color: "#F0F0F0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tpl.name}</div>
                                    <div style={{ fontSize: 11, color: "#9CA3AF", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                      {subtitle}
                                      {tpl.description ? ` · ${tpl.description.slice(0, 40)}${tpl.description.length > 40 ? "…" : ""}` : ""}
                                    </div>
                                  </div>
                                  {isMultiDay && (
                                    <span style={{ color: "#4A9D6E", fontSize: 11, fontWeight: 700, flexShrink: 0 }}>
                                      {isExpanded ? "▲" : "Pick day ▼"}
                                    </span>
                                  )}
                                </button>
                                <button
                                  onMouseDown={() => deleteTemplate(tpl.id)}
                                  title="Delete template"
                                  style={{ width: 26, height: 26, borderRadius: "50%", border: "none", background: "rgba(255,68,68,0.15)", color: "#FF6666", fontSize: 14, fontWeight: 800, cursor: "pointer", flexShrink: 0, lineHeight: 1, display: "flex", alignItems: "center", justifyContent: "center" }}
                                >×</button>
                              </div>
                              {isMultiDay && isExpanded && (
                                // Inline day picker. Each button shows
                                // the day's name + exercise count and
                                // calls loadTemplate with the right
                                // index. Clicking closes the dropdown.
                                <div style={{ padding: "0 14px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
                                  {(tpl.days || []).map((day: any, di: number) => (
                                    <button
                                      key={di}
                                      onMouseDown={() => loadTemplate(tpl, di)}
                                      style={{
                                        textAlign: "left", padding: "10px 12px",
                                        borderRadius: 10,
                                        background: "rgba(46,125,84,0.12)",
                                        border: "1px solid rgba(46,125,84,0.4)",
                                        color: "#F0F0F0", cursor: "pointer",
                                        display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8,
                                      }}
                                    >
                                      <div style={{ minWidth: 0 }}>
                                        <div style={{ fontSize: 12, fontWeight: 800 }}>
                                          {day.day_name || `Day ${di + 1}`}
                                        </div>
                                        <div style={{ fontSize: 10, color: "#9CA3AF", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                          {(day.exercises || []).length} exercise{(day.exercises || []).length !== 1 ? "s" : ""}
                                          {(day.exercises || []).slice(0, 3).length > 0 && ` · ${(day.exercises || []).slice(0, 3).map((e: any) => e.name).filter(Boolean).join(", ")}${(day.exercises || []).length > 3 ? "…" : ""}`}
                                        </div>
                                      </div>
                                      <span style={{ fontSize: 11, color: "#4A9D6E", fontWeight: 700, flexShrink: 0 }}>Use →</span>
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {/* "Build a Template" — opens an empty Builder modal so
                      the user can construct a multi-day template from
                      scratch (Push/Pull/Legs etc.). The richer flow
                      Joey asked for, with name + description + cover
                      emoji + multi-day. */}
                  <button
                    onClick={() => { setBuilderInitialDay1(undefined); setBuilderOpen(true); }}
                    style={{ padding: "10px 14px", borderRadius: 12, border: `1.5px solid ${C.blue}`, background: C.blue, color: "#fff", fontWeight: 700, fontSize: 13, cursor: "pointer", whiteSpace: "nowrap" }}
                  >🔨 Build Template</button>
                  {/* "Save current as Template" — pre-fills Day 1 with the
                      exercises in the current workout form. Convenience
                      shortcut so users don't have to retype. */}
                  <button
                    onClick={() => {
                      // Snapshot current form exercises into the Builder's
                      // initial Day 1. The Builder treats them as editable
                      // — user can rename, add days, set description.
                      const seed: TemplateExercise[] = exercises.map(ex => ({
                        name: ex.name,
                        sets: ex.sets,
                        reps: ex.reps,
                        ...(ex.weight ? { weight: ex.weight } : {}),
                        ...(ex.notes ? { notes: ex.notes } : {}),
                      }));
                      setBuilderInitialDay1(seed.length > 0 ? seed : undefined);
                      setBuilderOpen(true);
                    }}
                    disabled={exercises.length === 0}
                    style={{
                      padding: "10px 14px", borderRadius: 12,
                      border: `1.5px solid ${C.greenMid}`,
                      background: C.greenLight, color: C.sub,
                      fontWeight: 700, fontSize: 13,
                      cursor: exercises.length === 0 ? "not-allowed" : "pointer",
                      opacity: exercises.length === 0 ? 0.5 : 1,
                      whiteSpace: "nowrap",
                    }}
                  >💾 Save Current</button>
                </div>
              </div>
              </>)}

              {woSection === "cardio" && (<>
              <FitbitConnect />
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                {["running","walking","biking","swimming","rowing","lifting"].includes(woCategory) ? (
                  <>
                    {cardios.map((c, i) => (
                      <CardioForm
                        key={i}
                        entry={c}
                        index={i}
                        onChange={(patch) => patchCardio(i, patch)}
                        onRemove={cardios.length > 1 ? () => removeCardio(i) : undefined}
                        bodyMetrics={bodyMetrics}
                        swimDistanceFn={swimDistance}
                        estCaloriesFn={estimateCardioCalories}
                      />
                    ))}
                    <button
                      onClick={addCardio}
                      style={{
                        width: "100%", marginBottom: 14, padding: "11px",
                        borderRadius: 10, border: `1.5px dashed ${C.blue}`,
                        background: "transparent", color: "#4A9D6E",
                        fontWeight: 800, fontSize: 13, cursor: "pointer",
                      }}
                    >
                      + Add another cardio
                    </button>
                  </>
                ) : (
                  <button type="button" onClick={() => { setWoCategory("lifting"); setOtherTypeDuration(""); setOtherTypeDurationSec(""); }}
                    style={{ width: "100%", marginBottom: 14, padding: "11px", borderRadius: 10, border: `1.5px dashed ${C.blue}`, background: "transparent", color: "#4A9D6E", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                    ↩ Log running / biking / swimming instead
                  </button>
                )}
                <div style={{ marginBottom: 14 }}>
                  <label style={{ fontSize: 11, fontWeight: 700, color: C.sub, display: "block", marginBottom: 5, textTransform: "uppercase", letterSpacing: 0.8 }}>
                    Or a different type
                  </label>
                  <select style={iStyle}
                    value={["running","walking","biking","swimming","rowing","lifting"].includes(woCategory) ? "" : woCategory}
                    onChange={e => {
                      if (!e.target.value) return;
                      setWoCategory(e.target.value);
                      // Turn off cardio block since this is a different
                      // (non-running/walking/etc.) primary activity.
                      // KEEP lifting toggle as-is so users can combine
                      // e.g. "Sports + Lifting" or "HIIT + Lifting".
                      setIncludeCardio(false);
                    }}>
                    <option value="">— Pick one (Yoga, Pilates, etc.) —</option>
                    {WORKOUT_CATEGORIES.filter(c => !["running","walking","biking","swimming","rowing","lifting","hiit"].includes(c.id)).map(c => (
                      <option key={c.id} value={c.id}>{c.emoji}  {c.label}</option>
                    ))}
                  </select>
                </div>
                {!["running","walking","biking","swimming","rowing","lifting"].includes(woCategory) && (() => {
                  const cat = WORKOUT_CATEGORIES.find(c => c.id === woCategory);
                  if (!cat) return null;
                  return (
                    <div style={{ marginBottom: 14, padding: 14, borderRadius: 14, background: "rgba(46,125,84,0.08)", border: `1.5px solid ${C.blue}` }}>
                      <div style={{ fontSize: 12, fontWeight: 800, color: "#4A9D6E", marginBottom: 10 }}>{cat.emoji} {cat.label}</div>
                      <label style={{ fontSize: 10, fontWeight: 700, color: C.sub, display: "block", marginBottom: 4, textTransform: "uppercase", letterSpacing: 0.8 }}>Duration</label>
                      <div style={{ display: "flex", gap: 6, alignItems: "center", maxWidth: 220 }}>
                        <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="numeric" placeholder="min" value={otherTypeDuration} onChange={e => setOtherTypeDuration(e.target.value.replace(/[^0-9]/g, ""))} />
                        <span style={{ color: C.sub, fontWeight: 800, fontSize: 16 }}>:</span>
                        <input style={{ ...iStyle, flex: 1, minWidth: 0 }} type="text" inputMode="numeric" placeholder="sec" value={otherTypeDurationSec} onChange={e => setOtherTypeDurationSec(clampSecInput(e.target.value))} />
                      </div>
                    </div>
                  );
                })()}
              </div>
              </>)}

              {woSection === "tag" && (<>
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 4 }}>🤜 Tag Workout Partners</div>
                <div style={{ fontSize: 12, color: C.sub, marginBottom: 12 }}>Logging with friends? Tag them to count toward the Workout Partner badge.</div>
                <TagPicker
                  value={workoutTaggedUsers}
                  onChange={setWorkoutTaggedUsers}
                  excludeSelfId={user?.id}
                  placeholder="Search by name or @username…"
                />
              </div>
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ marginBottom: 14 }}>
                  <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 4 }}>🏢 Tag a business</div>
                  <div style={{ fontSize: 12, color: C.sub, marginBottom: 8 }}>Tag a gym, studio, or brand on Livelee — your post shows on their page.</div>
                  <TagPicker businessOnly value={taggedBusinesses} onChange={setTaggedBusinesses} placeholder="Search businesses on Livelee…" max={3} />
                </div>
              </div>
              </>)}

              <button onClick={() => { if (openEx !== null) closeExercise(); else setWoSection(null); }}
                style={{ width: "100%", padding: "15px 0", borderRadius: 18, border: "none", background: `linear-gradient(135deg,${C.blue},#4A9D6E)`, color: "#fff", fontWeight: 900, fontSize: 15, cursor: "pointer" }}>
                {openEx !== null ? "✓ Done — back to exercises" : "✓ Done — back to workout"}
              </button>
            </>)}
            </div>
          )}


          {/* --- NUTRITION TAB --- */}
          {logTab === "nutrition" && (() => {
            // Load goals on tab open
            if (!goalsLoaded && user) fetchMacroGoalsAndTotals();

            // Auto-calculated totals from food items
            const autoCalories = foodItems.reduce((s, f) => s + (parseFloat(f.calories) || 0) * (parseInt(f.qty || '1') || 1), 0);
            const autoProtein = foodItems.reduce((s, f) => s + (parseFloat(f.protein || '0') || 0) * (parseInt(f.qty || '1') || 1), 0);
            const autoCarbs = foodItems.reduce((s, f) => s + (parseFloat(f.carbs || '0') || 0) * (parseInt(f.qty || '1') || 1), 0);
            const autoFat = foodItems.reduce((s, f) => s + (parseFloat(f.fat || '0') || 0) * (parseInt(f.qty || '1') || 1), 0);
            // Use auto-calculated if items exist, else fall back to manual fields
            const displayProtein = autoProtein > 0 ? String(Math.round(autoProtein)) : protein;
            const displayCarbs = autoCarbs > 0 ? String(Math.round(autoCarbs)) : carbs;
            const displayFat = autoFat > 0 ? String(Math.round(autoFat)) : fat;
            const displayCalories = autoCalories > 0 ? autoCalories : parseFloat(foodItems.reduce((s, f) => String(parseFloat(s) + (parseFloat(f.calories) || 0) * (parseInt(f.qty || '1') || 1)), '0') || '0');

            function MacroBar({ label, current, goal, color }: { label: string; current: number; goal: number; color: string }) {
              const pct = goal > 0 ? Math.min(100, Math.round((current / goal) * 100)) : 0;
              const barColor = pct > 110 ? '#EF4444' : pct >= 80 ? '#4A9D6E' : '#F59E0B';
              return (
                <div style={{ marginBottom: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: '#F0F0F0' }}>{label}</span>
                    <span style={{ fontSize: 12, color: barColor, fontWeight: 700 }}>{current}g / {goal}g</span>
                  </div>
                  <div style={{ background: '#1B231E', borderRadius: 6, height: 8, overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', background: barColor, borderRadius: 6, transition: 'width 0.4s ease' }} />
                  </div>
                </div>
              );
            }

            return (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

              {/* Today's meals from the AI Coach plan (FIT-88) */}
              {nutSection === null && user && (
                <AiMealsToday userId={user.id} onSnap={() => {
                  const h = new Date().getHours();
                  setNutSection("meals");
                  openMeal(h < 11 ? "Breakfast" : h < 15 ? "Lunch" : h < 21 ? "Dinner" : "Snack");
                  setShowAIScanner(true);
                }} />
              )}
              {/* Meals / Supplements boxes */}
              {nutSection === null && (
                <div className="funnel-grid">
                  <button onClick={() => { setNutSection("meals"); if (typeof window !== "undefined") window.scrollTo(0, 0); }} className="funnel-box" style={{ border: `2px solid ${C.greenMid}`, background: C.white, minHeight: 190 }}>
                    <span style={{ fontSize: 40 }}>🍽️</span>
                    <span style={{ fontWeight: 900, fontSize: 18, color: C.text }}>Meals</span>
                    <span style={{ fontSize: 12, color: C.sub, fontWeight: 700 }}>Breakfast · Lunch · Dinner · Snack</span>
                  </button>
                  <button onClick={() => { setNutSection("supplements"); if (typeof window !== "undefined") window.scrollTo(0, 0); }} className="funnel-box" style={{ border: `2px solid ${C.greenMid}`, background: C.white, minHeight: 190 }}>
                    <span style={{ fontSize: 40 }}>💊</span>
                    <span style={{ fontWeight: 900, fontSize: 18, color: C.text }}>Supplements</span>
                    <span style={{ fontSize: 12, color: C.sub, fontWeight: 700 }}>{supplements.length ? `${supplements.length} added` : "Protein, creatine, vitamins…"}</span>
                  </button>
                </div>
              )}

              {/* Breakfast / Lunch / Dinner / Snack boxes */}
              {nutSection === "meals" && !nutMeal && (
                <div className="funnel-grid">
                  {MEAL_BOXES.map(m => {
                    const d = mealDraftsRef.current[m];
                    const n = d ? d.items.filter(f => f.name.trim()).length : 0;
                    return (
                      <button key={m} onClick={() => openMeal(m)} className="funnel-box" style={{ border: `2px solid ${n ? C.blue : C.greenMid}`, background: C.white, minHeight: 150 }}>
                        <span style={{ fontSize: 36 }}>{MEAL_EMOJI[m]}</span>
                        <span style={{ fontWeight: 900, fontSize: 17, color: C.text }}>{m}</span>
                        <span style={{ fontSize: 12, color: n ? "#4A9D6E" : C.sub, fontWeight: 700 }}>{n ? `${n} item${n === 1 ? "" : "s"} · not saved yet` : "Tap to log"}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Supplements page */}
              {nutSection === "supplements" && (<>
              {/* ── Supplements ─────────────────────────────────────────────
                  Add supplements (name + optional photo), similar to the
                  favorites pattern. Stored on the nutrition log and shown on
                  the activity card alongside the rest of the nutrition. ── */}
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 4 }}>💊 Supplements</div>
                <div style={{ fontSize: 12, color: C.sub, marginBottom: 14 }}>Add anything you took — protein, creatine, vitamins, etc.</div>

                {/* ⭐ Favorites — one-tap re-add of saved supplements, mirrors
                    the food favorites bar. Tap a favorite to add it to this
                    log. The ☆/★ on the add row below saves the typed name. */}
                <div style={{ marginBottom: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                    <div style={{ fontSize: 12, fontWeight: 800, color: C.gold }}>⭐ Favorites</div>
                    {suppName.trim() && (
                      <button
                        onClick={async () => {
                          if (!user || !suppName.trim()) return;
                          // Upload the photo first if one was picked, so the
                          // favorite stores a real URL (not a data: blob).
                          let url = suppPhoto;
                          if (url && url.startsWith("data:")) {
                            try { url = await uploadPhoto(await compressImage(url), "activity", `${user.id}/supplement-fav-${Date.now()}.jpg`); } catch { url = null; }
                          }
                          const saved = await saveSupplement(user.id, { name: suppName.trim(), photo_url: url });
                          if (saved) setSuppFavRefresh(k => k + 1);
                        }}
                        style={{ background: "none", border: "none", color: C.gold, fontSize: 12, fontWeight: 700, cursor: "pointer" }}>
                        ☆ Save "{suppName.trim().length > 14 ? suppName.trim().slice(0, 14) + "…" : suppName.trim()}"
                      </button>
                    )}
                  </div>
                  {suppFavorites.length > 0 ? (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingBottom: 4 }}>
                      {/* No horizontal scroll: up to 4 wrap; more collapse into
                          a "+N" tile that opens a full-screen picker. */}
                      {(suppFavorites.length > 4 ? suppFavorites.slice(0, 3) : suppFavorites).map(fav => renderSuppCard(fav))}
                      {suppFavorites.length > 4 ? (
                        <button
                          onClick={() => setShowAllSupps(true)}
                          style={{ width: 96, flexShrink: 0, borderRadius: 12, background: "#111811", border: "1px dashed #2A3A2A", cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", minHeight: 95, color: C.text }}>
                          <span style={{ fontSize: 20, fontWeight: 900, color: "#4A9D6E" }}>+{suppFavorites.length - 3}</span>
                          <span style={{ fontSize: 11, fontWeight: 700, marginTop: 2 }}>See all</span>
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: C.sub }}>No saved supplements yet — add one below, then tap ☆ to save it.</div>
                  )}
                  {showAllSupps ? (
                    <div onClick={() => setShowAllSupps(false)} style={{ position: "fixed", inset: 0, zIndex: 9998, background: "rgba(0,0,0,0.75)", display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
                      <div onClick={e => e.stopPropagation()} style={{ background: "#0E1311", border: "1px solid #1B231E", borderRadius: 20, width: "100%", maxWidth: 460, maxHeight: "85vh", display: "flex", flexDirection: "column", overflow: "hidden" }}>
                        <div style={{ padding: "16px 18px 12px", borderBottom: "1px solid #1B231E", display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
                          <div style={{ fontWeight: 900, fontSize: 16, color: C.text }}>Saved supplements <span style={{ color: C.sub, fontSize: 13 }}>({suppFavorites.length})</span></div>
                          <button onClick={() => setShowAllSupps(false)} style={{ width: 34, height: 34, borderRadius: "50%", border: "none", background: "#1B231E", color: C.text, fontSize: 18, cursor: "pointer" }}>×</button>
                        </div>
                        <div style={{ flex: 1, overflowY: "auto", padding: "14px 18px" }}>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                            {suppFavorites.map(fav => renderSuppCard(fav))}
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : null}
                </div>

                {/* Added supplements */}
                {supplements.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 14 }}>
                    {supplements.map((s, i) => (
                      <div key={i} style={{ display: "inline-flex", alignItems: "center", gap: 8, background: C.greenLight, border: `1px solid ${C.greenMid}`, borderRadius: 999, padding: "5px 8px 5px 6px" }}>
                        {s.photo_url
                          ? <img src={s.photo_url} alt="" style={{ width: 26, height: 26, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
                          : <span style={{ width: 26, height: 26, borderRadius: "50%", background: "#1F2E27", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, flexShrink: 0 }}>💊</span>}
                        <span style={{ fontSize: 13, fontWeight: 700, color: C.text }}>{s.name}</span>
                        <button onClick={() => setSupplements(arr => arr.filter((_, j) => j !== i))} aria-label="Remove supplement" title="Remove supplement"
                          style={{ width: 22, height: 22, borderRadius: "50%", border: "1px solid rgba(255,68,68,0.4)", background: "rgba(255,68,68,0.12)", color: "#FF6B6B", fontSize: 15, fontWeight: 800, lineHeight: 1, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>×</button>
                      </div>
                    ))}
                  </div>
                )}

                {supplements.length >= 2 && user?.id && (
                  <button
                    onClick={async () => {
                      const name = window.prompt("Name this stack (e.g. Morning stack):");
                      if (!name?.trim()) return;
                      const created = await saveStack(user.id, name.trim(), supplements.map(s2 => ({ name: s2.name, photo_url: s2.photo_url })));
                      if (created) setSuppFavRefresh(k => k + 1);
                    }}
                    style={{ width: "100%", marginBottom: 12, fontSize: 12, fontWeight: 800, padding: "9px 0", borderRadius: 10, border: `1.5px dashed ${C.blue}`, background: "transparent", color: "#4A9D6E", cursor: "pointer" }}>
                    ⭐ Save these {supplements.length} as a stack
                  </button>
                )}
                {factsEditFor && (
                  <SupplementFactsEditor
                    supplement={factsEditFor}
                    onClose={() => setFactsEditFor(null)}
                    onSaved={() => setSuppFavRefresh(k => k + 1)}
                  />
                )}

                {/* Add row: optional photo + name + add button */}
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <label style={{ flexShrink: 0, cursor: "pointer" }}>
                    <input type="file" accept="image/*" style={{ display: "none" }} onChange={e => loadPhoto(e, setSuppPhoto)} />
                    <div style={{ width: 46, height: 46, borderRadius: 12, border: `1.5px dashed ${suppPhoto ? C.blue : C.greenMid}`, background: suppPhoto ? "transparent" : C.greenLight, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
                      {suppPhoto
                        ? <img src={suppPhoto} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                        : <span style={{ fontSize: 18 }}>📷</span>}
                    </div>
                  </label>
                  <input
                    style={{ ...iStyle, flex: 1, marginBottom: 0 }}
                    placeholder="Supplement name (e.g. Creatine)"
                    value={suppName}
                    onChange={e => setSuppName(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter" && suppName.trim()) {
                        e.preventDefault();
                        setSupplements(arr => [...arr, { name: suppName.trim(), photo_url: suppPhoto }]);
                        setSuppName(""); setSuppPhoto(null);
                      }
                    }}
                  />
                  <button
                    onClick={() => {
                      if (!suppName.trim()) return;
                      setSupplements(arr => [...arr, { name: suppName.trim(), photo_url: suppPhoto }]);
                      setSuppName(""); setSuppPhoto(null);
                    }}
                    disabled={!suppName.trim()}
                    style={{ flexShrink: 0, padding: "11px 16px", borderRadius: 12, border: "none", background: suppName.trim() ? `linear-gradient(135deg,${C.blue},#4A9D6E)` : "#1B231E", color: "#fff", fontWeight: 800, fontSize: 13, cursor: suppName.trim() ? "pointer" : "not-allowed" }}>
                    + Add
                  </button>
                </div>
              </div>

              <SaveErrorBanner />
              <PrivacyToggle />
              <button onClick={handleSave} disabled={loading} style={{ width: "100%", padding: "16px 0", borderRadius: 18, border: "none", background: loading ? C.greenMid : `linear-gradient(135deg,${C.blue},#4A9D6E)`, color: "#fff", fontWeight: 900, fontSize: 16, cursor: loading ? "not-allowed" : "pointer" }}>
                {loading ? "Saving..." : "💾 Save & close"}
              </button>
              </>)}

              {/* A single meal page */}
              {nutSection === "meals" && nutMeal && (<>
              {/* Food search + items */}
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8, flexWrap: "wrap" }}>
                  <div style={{ fontWeight: 800, fontSize: 15, color: C.text }}>What did you eat?</div>
                  <div style={{ display: "flex", gap: 6 }}>
                    {/* "Scan with AI" is only shown when the feature is enabled
                        via env flag. The scan calls /api/ai-food-scan which needs
                        ANTHROPIC_API_KEY on the server; if that key isn't set the
                        endpoint 503s and the button looks broken to an App Store
                        reviewer (Guideline 2.1). Enable by setting BOTH
                        ANTHROPIC_API_KEY (server) and NEXT_PUBLIC_AI_SCAN_ENABLED=true. */}
                    {process.env.NEXT_PUBLIC_AI_SCAN_ENABLED === "true" && (
                      <button onClick={() => setShowAIScanner(true)}
                        style={{ fontSize: 12, fontWeight: 800, padding: "6px 14px", borderRadius: 20, border: "none", background: "linear-gradient(135deg, #1F5F3F, #4A9D6E)", color: "#fff", cursor: "pointer", display: "flex", alignItems: "center", gap: 5 }}>
                        🤖 Scan with AI
                      </button>
                    )}
                    <button onClick={() => setFoodItems(f => [...f, { name: "", calories: "" }])}
                      style={{ fontSize: 12, fontWeight: 700, padding: "6px 14px", borderRadius: 20, border: `1.5px solid ${C.blue}`, background: C.greenLight, color: "#4A9D6E", cursor: "pointer" }}>
                      + Manual
                    </button>
                  </div>
                </div>



                {/* Favorites — one-tap re-log of saved foods + combo meals */}
                {user?.id ? (
                  <FoodFavorites
                    userId={user.id}
                    currentMealType={mealType}
                    lockedMeal={mealType}
                    refreshKey={favoritesRefreshKey}
                    onAddFood={(food: SavedFoodItem) => {
                      addOrIncrementFood({
                        name: food.name,
                        calories: String(food.calories ?? ""),
                        protein: food.protein !== undefined ? String(food.protein) : undefined,
                        carbs: food.carbs !== undefined ? String(food.carbs) : undefined,
                        fat: food.fat !== undefined ? String(food.fat) : undefined,
                        servingSize: food.servingSize,
                        qty: food.qty || "1",
                        photoUrl: food.photoUrl,
                      });
                      // If this favorite has a saved photo, auto-attach it to
                      // the nutrition post (so it shows on the activity/share
                      // card). It's already an uploaded URL; the submit logic
                      // passes http URLs through without re-uploading.
                      if (food.photoUrl) {
                        setFeedPhotos(p => p.includes(food.photoUrl!) ? p : [...p, food.photoUrl!]);
                        setFeedPhotoTypes(t => [...t, 'image']);
                        // Also store for the nutrition activity card (keyed by
                        // food name → shows on the card every time).
                        setFoodItemPhotos(p => ({ ...p, [food.name || `food-${Date.now()}`]: food.photoUrl! }));
                      }
                    }}
                    onAddCombo={(items: SavedFoodItem[]) => {
                      setFoodItems(f => [...f, ...items.map(it => ({
                        name: it.name,
                        calories: String(it.calories ?? ""),
                        protein: it.protein !== undefined ? String(it.protein) : undefined,
                        carbs: it.carbs !== undefined ? String(it.carbs) : undefined,
                        fat: it.fat !== undefined ? String(it.fat) : undefined,
                        servingSize: it.servingSize,
                        qty: it.qty || "1",
                        photoUrl: it.photoUrl,
                      }))]);
                      // Attach any photos the combo's items carry.
                      const comboPhotos = items.map(it => it.photoUrl).filter((u): u is string => !!u);
                      if (comboPhotos.length > 0) {
                        setFeedPhotos(p => [...p, ...comboPhotos.filter(u => !p.includes(u))]);
                        setFeedPhotoTypes(t => [...t, ...comboPhotos.map(() => 'image' as const)]);
                        // Store each combo item's photo for the activity card.
                        setFoodItemPhotos(p => {
                          const next = { ...p };
                          items.forEach((it, idx) => { if (it.photoUrl) next[it.name || `combo-${idx}-${Date.now()}`] = it.photoUrl; });
                          return next;
                        });
                      }
                    }}
                  />
                ) : null}

                {/* Food search */}
                <FoodSearchInput
                  onSelect={(food) => {
                    addOrIncrementFood({
                      name: food.name,
                      calories: String(food.calories),
                      protein: String(food.protein),
                      carbs: String(food.carbs),
                      fat: String(food.fat),
                      servingSize: food.servingSize,
                      qty: '1',
                    });
                  }}
                />
                {foodItems.length === 0 ? (
                  <div style={{ textAlign: "center", padding: "12px 0", color: C.sub, fontSize: 13 }}>
                    Search for foods above or add manually
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {foodItems.map((item, i) => (
                      <div key={i} style={{ background: '#0D0D0D', borderRadius: 14, padding: '10px 12px', border: '1px solid #1B231E' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                          <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
                          <input
                            style={{ ...iStyle, width: '100%', fontSize: 13, padding: '7px 10px' }}
                            placeholder="Food name"
                            value={item.name}
                            onChange={e => setFoodItems(f => f.map((x, j) => j === i ? { ...x, name: e.target.value } : x))}
                            onFocus={() => setFoodAutofillIdx(i)}
                            onBlur={() => setTimeout(() => setFoodAutofillIdx(c => c === i ? null : c), 150)}
                          />
                          {(() => {
                            // Suggest previously-logged foods matching what's typed.
                            // One-tap fills name + all macros from the last time it
                            // was logged. Hidden once a row already has macros so it
                            // doesn't get in the way after a pick.
                            if (foodAutofillIdx !== i) return null;
                            const q = (item.name || '').trim().toLowerCase();
                            if (q.length < 2) return null;
                            const matches = savedFoodsList
                              .filter(s => !s.is_meal && s.name && s.name.toLowerCase().includes(q))
                              .slice(0, 6);
                            if (matches.length === 0) return null;
                            return (
                              <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, marginTop: 4, background: '#111811', border: '1px solid #1B231E', borderRadius: 10, boxShadow: '0 10px 30px rgba(0,0,0,0.5)', overflow: 'hidden' }}>
                                {matches.map((s) => (
                                  <button
                                    key={s.id}
                                    onMouseDown={() => {
                                      // Autofill this row from the saved food.
                                      setFoodItems(f => f.map((x, j) => j === i ? {
                                        ...x,
                                        name: s.name,
                                        calories: String(s.calories ?? ''),
                                        protein: s.protein != null ? String(s.protein) : x.protein,
                                        carbs: s.carbs != null ? String(s.carbs) : x.carbs,
                                        fat: s.fat != null ? String(s.fat) : x.fat,
                                        servingSize: s.serving_size || x.servingSize,
                                        photoUrl: s.photo_url || x.photoUrl,
                                      } : x));
                                      setFoodAutofillIdx(null);
                                    }}
                                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%', textAlign: 'left', padding: '8px 10px', border: 'none', background: 'transparent', cursor: 'pointer', borderBottom: '1px solid #1F2E27' }}
                                  >
                                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: '#F0F0F0', fontSize: 13, fontWeight: 600 }}>
                                      {s.name}
                                      {s.serving_size ? <span style={{ color: '#9CA3AF', fontWeight: 400 }}> · {s.serving_size}</span> : null}
                                    </span>
                                    <span style={{ flexShrink: 0, color: '#F5A623', fontSize: 12, fontWeight: 700 }}>{s.calories} cal</span>
                                  </button>
                                ))}
                              </div>
                            );
                          })()}
                          </div>
                          <input
                            style={{ ...iStyle, width: 70, flexShrink: 0, fontSize: 13, padding: '7px 8px', textAlign: 'center' as const }}
                            type="text" inputMode="numeric" placeholder="kcal"
                            value={item.calories}
                            onChange={e => setFoodItems(f => f.map((x, j) => j === i ? { ...x, calories: e.target.value } : x))}
                          />
                          <button
                            onClick={() => {
                              if (!user?.id) return;
                              const input = document.createElement('input');
                              input.type = 'file';
                              input.accept = 'image/*';
                              input.onchange = () => {
                                const file = input.files?.[0];
                                if (!file) return;
                                const reader = new FileReader();
                                reader.onload = async (ev) => {
                                  const dataUrl = ev.target?.result as string;
                                  if (!dataUrl) return;
                                  try {
                                    const compressed = await compressImage(dataUrl);
                                    const url = await uploadPhoto(compressed, 'posts', `${user.id}/fav-${Date.now()}-${i}.jpg`);
                                    if (url) {
                                      // Remember on the item (so star-to-save keeps it with the favorite)
                                      setFoodItems(f => f.map((x, j) => j === i ? { ...x, photoUrl: url } : x));
                                      // Auto-attach to the nutrition post
                                      setFeedPhotos(p => p.includes(url) ? p : [...p, url]);
                                      setFeedPhotoTypes(t => [...t, 'image']);
                                      // And to the nutrition activity card
                                      setFoodItemPhotos(p => ({ ...p, [item.name || `food-${i}-${Date.now()}`]: url }));
                                    }
                                  } catch (err) { console.warn('[food photo] upload failed', err); }
                                };
                                reader.readAsDataURL(file);
                              };
                              input.click();
                            }}
                            title={item.photoUrl ? "Photo attached" : "Add photo"}
                            style={{ width: 30, height: 30, borderRadius: "50%", border: "none", background: item.photoUrl ? "#1F3D2D" : "#1B231E", color: item.photoUrl ? "#4ADE80" : "#4A9D6E", fontSize: 14, cursor: "pointer", flexShrink: 0 }}>📷</button>
                          <button
                            onClick={async () => {
                              if (!user?.id || !item.name?.trim()) return;
                              const saved = await saveFood(user.id, item as SavedFoodItem, mealType);
                              if (saved) setFavoritesRefreshKey(k => k + 1);
                            }}
                            title="Save as favorite"
                            style={{ width: 30, height: 30, borderRadius: "50%", border: "none", background: "#1B231E", color: "#F5A623", fontSize: 15, cursor: "pointer", flexShrink: 0 }}>☆</button>
                          <button onClick={() => setFoodItems(f => f.filter((_, j) => j !== i))} aria-label="Remove item" title="Remove item"
                            style={{ width: 30, height: 30, borderRadius: "50%", border: "1px solid rgba(255,68,68,0.4)", background: "rgba(255,68,68,0.12)", color: "#FF6B6B", fontSize: 20, fontWeight: 800, lineHeight: 1, cursor: "pointer", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 0 }}>×</button>
                        </div>
                        {/* Macro detail row — ALWAYS editable so manually-added
                            foods (and favorites saved from them) can carry
                            protein/carbs/fat, not just foods from the database. */}
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' as const, alignItems: 'center', marginTop: 6 }}>
                          {/* Quantity — how many of this item you had. Multiplies
                              into the calorie/macro totals; keeps one row (one
                              photo) instead of duplicating. */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginRight: 2 }}>
                            <span style={{ fontSize: 10, color: '#9CA3AF' }}>Qty</span>
                            <button onClick={() => setFoodItems(f => f.map((x, j) => j === i ? { ...x, qty: String(Math.max(1, (parseInt(x.qty || '1') || 1) - 1)) } : x))}
                              aria-label="Decrease quantity"
                              style={{ width: 24, height: 24, borderRadius: 7, border: '1px solid #1B231E', background: '#1B231E', color: '#4A9D6E', fontSize: 15, fontWeight: 800, cursor: 'pointer', lineHeight: 1, flexShrink: 0, padding: 0 }}>−</button>
                            <span style={{ fontSize: 13, fontWeight: 800, color: '#F0F0F0', minWidth: 22, textAlign: 'center' as const }}>×{parseInt(item.qty || '1') || 1}</span>
                            <button onClick={() => setFoodItems(f => f.map((x, j) => j === i ? { ...x, qty: String((parseInt(x.qty || '1') || 1) + 1) } : x))}
                              aria-label="Increase quantity"
                              style={{ width: 24, height: 24, borderRadius: 7, border: '1px solid #1B231E', background: '#1B231E', color: '#4A9D6E', fontSize: 15, fontWeight: 800, cursor: 'pointer', lineHeight: 1, flexShrink: 0, padding: 0 }}>+</button>
                          </div>
                          <span style={{ fontSize: 10, color: '#9CA3AF' }}>Macros</span>
                          {['protein', 'carbs', 'fat'].map(k => (
                            <div key={k} style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
                              <input
                                style={{ ...iStyle, width: 52, padding: '4px 6px', fontSize: 11, textAlign: 'center' as const }}
                                type="text" inputMode="decimal" placeholder="0"
                                value={(item as any)[k] || ''}
                                onChange={e => setFoodItems(f => f.map((x, j) => j === i ? { ...x, [k]: e.target.value } : x))}
                              />
                              <span style={{ fontSize: 10, color: '#9CA3AF' }}>{k[0].toUpperCase()}</span>
                            </div>
                          ))}
                          {item.servingSize && <span style={{ fontSize: 10, color: '#6B7280' }}>{item.servingSize}</span>}
                        </div>
                      </div>
                    ))}
                    {/* Second "+ Add Food" button at the BOTTOM of the list so
                        you can add the next food right where you just finished —
                        no scrolling back up to the section header. Mirrors the
                        "+ Add Exercise" pattern on the workout tab. */}
                    <button onClick={() => setFoodItems(f => [...f, { name: "", calories: "" }])}
                      style={{ width: "100%", marginTop: 6, fontSize: 13, fontWeight: 800, padding: "11px 0", borderRadius: 12, border: `1.5px dashed ${C.blue}`, background: C.greenLight, color: "#4A9D6E", cursor: "pointer" }}>
                      + Add Food
                    </button>
                    {/* Auto-calculated totals */}
                    {autoCalories > 0 && (
                      <div style={{ background: '#111811', borderRadius: 12, padding: '10px 14px', border: '1px solid #1F5F3F', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap' as const, gap: 8 }}>
                        <span style={{ fontSize: 12, fontWeight: 800, color: '#4A9D6E' }}>This meal:</span>
                        <div style={{ display: 'flex', gap: 14 }}>
                          <span style={{ fontSize: 12, color: '#F5A623', fontWeight: 700 }}>{Math.round(autoCalories)} cal</span>
                          {autoProtein > 0 && <span style={{ fontSize: 12, color: '#F0F0F0' }}>{Math.round(autoProtein)}g P</span>}
                          {autoCarbs > 0 && <span style={{ fontSize: 12, color: '#F0F0F0' }}>{Math.round(autoCarbs)}g C</span>}
                          {autoFat > 0 && <span style={{ fontSize: 12, color: '#F0F0F0' }}>{Math.round(autoFat)}g F</span>}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Photo of the meal */}
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 12 }}>📸 Photo</div>
                <label style={{ display: "block", cursor: "pointer" }}>
                  {mealPhotos[mealType] ? (
                    <div style={{ position: "relative" }}>
                      <img src={mealPhotos[mealType]} style={{ width: "100%", maxHeight: 320, objectFit: "cover", borderRadius: 14, display: "block" }} alt="" />
                      <button
                        onClick={e => { e.preventDefault(); setMealPhotos(p => { const n = { ...p }; delete n[mealType]; return n; }); }}
                        aria-label="Remove photo"
                        style={{ position: "absolute", top: 8, right: 8, width: 30, height: 30, borderRadius: "50%", background: "rgba(0,0,0,0.65)", border: "none", color: "#fff", fontSize: 16, cursor: "pointer" }}>×</button>
                    </div>
                  ) : (
                    <div style={{ border: `2px dashed ${C.greenMid}`, borderRadius: 14, padding: "22px 0", textAlign: "center", background: C.greenLight }}>
                      <div style={{ fontSize: 24, marginBottom: 4 }}>📸</div>
                      <div style={{ fontSize: 13, fontWeight: 700, color: "#4A9D6E" }}>Add a photo of your {mealType.toLowerCase()}</div>
                    </div>
                  )}
                  <input type="file" accept="image/*" style={{ display: "none" }} onChange={e => loadPhoto(e, (url) => setMealPhotos(p => ({ ...p, [mealType]: url })))} />
                </label>
              </div>

              {/* Notes */}
              <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 14 }}>Notes</div>
                <textarea rows={3} style={{ ...iStyle, resize: "none" }} placeholder="How was it? Where from? Anything to remember…" value={nutNotes} onChange={e => setNutNotes(e.target.value)} />
                <div style={{ marginTop: 14 }}>
                  <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 4 }}>🏢 Tag a business</div>
                  <div style={{ fontSize: 12, color: C.sub, marginBottom: 8 }}>Tag a restaurant, meal-prep, or brand on Livelee — your post shows on their page.</div>
                  <TagPicker businessOnly value={taggedBusinesses} onChange={setTaggedBusinesses} placeholder="Search businesses on Livelee…" max={3} />
                </div>
              </div>

              {/* Save this meal as a favorite for next time */}
              {foodItems.some(f => f.name.trim()) && user?.id && (
                <div style={{ background: C.white, borderRadius: 22, padding: 20, border: "2px solid rgba(245,166,35,0.45)" }}>
                  <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 4 }}>⭐ Save this meal</div>
                  <div style={{ fontSize: 12, color: C.sub, marginBottom: 12 }}>It'll show at the top of {mealType} next time — one tap to log it again.</div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <input style={{ ...iStyle, flex: 1, marginBottom: 0 }} placeholder={foodItems.filter(f => f.name.trim()).length === 1 ? "Name (optional)" : `Name (e.g. My usual ${mealType.toLowerCase()})`}
                      value={favMealName} onChange={e => { setFavMealName(e.target.value); setFavMealMsg(null); }} />
                    <button onClick={saveMealFavorite} disabled={favMealBusy}
                      style={{ flexShrink: 0, padding: "11px 16px", borderRadius: 12, border: "1.5px solid #F5A623", background: "transparent", color: "#F5A623", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>
                      {favMealBusy ? "Saving…" : "⭐ Save"}
                    </button>
                  </div>
                  {favMealMsg && <div style={{ fontSize: 12, fontWeight: 700, color: favMealMsg.startsWith("⭐") ? "#F5A623" : "#FF6B6B", marginTop: 8 }}>{favMealMsg}</div>}
                </div>
              )}

              <SaveErrorBanner />
              <PrivacyToggle />
              <button onClick={handleSave} disabled={loading} style={{ width: "100%", padding: "16px 0", borderRadius: 18, border: "none", background: loading ? C.greenMid : `linear-gradient(135deg,${C.blue},#4A9D6E)`, color: "#fff", fontWeight: 900, fontSize: 16, cursor: loading ? "not-allowed" : "pointer" }}>
                {loading ? "Saving..." : `💾 Save ${mealType.toLowerCase()} & close`}
              </button>
              </>)}
            </div>
            );
          })()}
          {/* --- WELLNESS TAB (boxed) --- */}
          {logTab === "wellness" && (() => {
            const picked = (t: string) => wellnessActivities.some(a => a.type.toLowerCase() === t.toLowerCase());
            const setDur = (t: string, v: string) => setWellnessActivities(prev => prev.map(a => a.type.toLowerCase() === t.toLowerCase() ? { ...a, duration: v.replace(/[^0-9]/g, "").slice(0, 4) } : a));
            const back = () => { setWlSection(null); if (typeof window !== "undefined") window.scrollTo(0, 0); };
            const extrasCount = (wellnessPhotoUrl ? 1 : 0) + wellnessTaggedUsers.length + taggedBusinesses.length + (wellnessNotes.trim() ? 1 : 0);
            const doneBtn = (
              <button onClick={back} style={{ width: "100%", padding: "14px 0", borderRadius: 16, border: `2px solid ${C.blue}`, background: "transparent", color: "#4A9D6E", fontWeight: 900, fontSize: 15, cursor: "pointer" }}>
                ✓ Done
              </button>
            );

            // ── Category page: activity boxes, most-logged first ──
            if (wlSection && wlSection !== "extras") {
              const cat = WL_CATS.find(c => c.key === wlSection)!;
              const customs = wlSection === "mind" || wlSection === "recovery" || wlSection === "body"
                ? wellnessActivities.filter(a => !wlCatOf(a.type) && (a as any).cat === wlSection) : [];
              const types = [...cat.types].sort((x, y) => wlCount(y) - wlCount(x) || cat.types.indexOf(x) - cat.types.indexOf(y));
              const pickedHere = wellnessActivities.filter(a => wlCatOf(a.type) === wlSection || customs.includes(a));
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  {wlSection !== "fasting" && (
                    <div className="ex-grid">
                      {types.map(t => {
                        const on = picked(t); const n = wlCount(t);
                        return (
                          <button key={t} onClick={() => toggleWellness(t)} className="funnel-box"
                            style={{ position: "relative", minHeight: 118, padding: "14px 8px", border: `2px solid ${on ? C.blue : C.greenMid}`, background: on ? "rgba(46,125,84,0.12)" : C.white }}>
                            {on && <span style={{ position: "absolute", top: 8, right: 10, fontSize: 14, color: "#4A9D6E", fontWeight: 900 }}>✓</span>}
                            <span style={{ fontSize: 30 }}>{WL_EMOJI[t] || "🌿"}</span>
                            <span style={{ fontWeight: 900, fontSize: 14, color: C.text, textAlign: "center", lineHeight: 1.2 }}>{t}</span>
                            <span style={{ fontSize: 11, color: n ? "#4A9D6E" : C.sub, fontWeight: 700 }}>{n ? `Logged ${n}×` : "Tap to add"}</span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Durations for what you picked here */}
                  {wlSection !== "fasting" && pickedHere.length > 0 && (
                    <div style={{ background: C.white, borderRadius: 22, padding: 18, border: `2px solid ${C.greenMid}` }}>
                      <div style={{ fontWeight: 800, fontSize: 14, color: C.text, marginBottom: 10 }}>How long? <span style={{ color: C.sub, fontWeight: 600, fontSize: 12 }}>(minutes, optional)</span></div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                        {pickedHere.map(a => (
                          <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <span style={{ fontSize: 20, width: 26, textAlign: "center" }}>{WL_EMOJI[a.type] || "🌿"}</span>
                            <span style={{ flex: 1, minWidth: 0, fontWeight: 800, fontSize: 14, color: C.text }}>{a.type}</span>
                            <input style={{ ...iStyle, width: 90, marginBottom: 0, textAlign: "center" }} inputMode="numeric" placeholder="min" value={a.duration} onChange={e => setDur(a.type, e.target.value)} />
                            <button onClick={() => setWellnessActivities(prev => prev.filter(x => x.id !== a.id))} aria-label={`Remove ${a.type}`}
                              style={{ width: 34, height: 34, borderRadius: 10, border: `1.5px solid ${C.greenMid}`, background: "transparent", color: "#EF4444", fontSize: 15, fontWeight: 800, cursor: "pointer", flexShrink: 0 }}>✕</button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Something not on the list */}
                  {wlSection !== "fasting" && (
                    <div style={{ display: "flex", gap: 8 }}>
                      <input style={{ ...iStyle, flex: 1, marginBottom: 0 }} placeholder="Something else? Type it here" value={wlCustom} maxLength={40}
                        onChange={e => setWlCustom(e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter" && wlCustom.trim()) { const t = wlCustom.trim(); setWellnessActivities(p => [...p, { id: `w-${Date.now()}`, type: t, duration: "", cat: wlSection } as any]); setWlCustom(""); } }} />
                      <button disabled={!wlCustom.trim()} onClick={() => { const t = wlCustom.trim(); if (!t) return; setWellnessActivities(p => [...p, { id: `w-${Date.now()}`, type: t, duration: "", cat: wlSection } as any]); setWlCustom(""); }}
                        style={{ flexShrink: 0, padding: "0 16px", borderRadius: 12, border: `1.5px solid ${C.blue}`, background: "transparent", color: "#4A9D6E", fontWeight: 800, fontSize: 13, cursor: "pointer" }}>+ Add</button>
                    </div>
                  )}

                  {/* Fasting page */}
                  {wlSection === "fasting" && (
                    <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${hasFasting ? C.blue : C.greenMid}` }}>
                      <div style={{ fontWeight: 900, fontSize: 16, color: C.text, marginBottom: 4 }}>⏳ How long did you fast?</div>
                      <div style={{ fontSize: 12, color: C.sub, marginBottom: 12, lineHeight: 1.4 }}>Fasts of <strong style={{ color: C.text }}>12 hours or more</strong> count.{wlCount("Fasting") ? ` You've logged ${wlCount("Fasting")} fast${wlCount("Fasting") === 1 ? "" : "s"}.` : ""}</div>
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
                        {["12", "14", "16", "18", "20", "24"].map(h => (
                          <button key={h} onClick={() => { setFastingHours(h); if (!hasFasting) toggleWellness("Fasting"); }}
                            style={{ padding: "10px 16px", borderRadius: 12, border: `2px solid ${hasFasting && fastingHours === h ? C.blue : C.greenMid}`, background: hasFasting && fastingHours === h ? "rgba(46,125,84,0.15)" : "transparent", color: C.text, fontWeight: 900, fontSize: 15, cursor: "pointer" }}>{h}h</button>
                        ))}
                      </div>
                      <input style={iStyle} inputMode="numeric" placeholder="Or type hours, e.g. 17" value={fastingHours}
                        onChange={e => { const v = e.target.value.replace(/[^0-9.]/g, "").slice(0, 4); setFastingHours(v); if (v && !hasFasting) toggleWellness("Fasting"); }} />
                      {hasFasting && (
                        <button onClick={() => { toggleWellness("Fasting"); setFastingHours(""); }} style={{ marginTop: 10, background: "none", border: "none", color: "#EF4444", fontWeight: 700, fontSize: 12, cursor: "pointer", padding: 0 }}>Remove fast</button>
                      )}
                    </div>
                  )}
                  {doneBtn}
                </div>
              );
            }

            // ── Photo & tag a friend ──
            if (wlSection === "extras") {
              return (
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                    <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 10 }}>📸 Photo</div>
                    {wellnessPhotoUrl ? (
                      <div style={{ position: "relative" }}>
                        <img src={wellnessPhotoUrl} style={{ width: "100%", maxHeight: 320, objectFit: "cover", borderRadius: 14, display: "block" }} alt="" />
                        <button onClick={() => setWellnessPhotoUrl(null)} aria-label="Remove photo" style={{ position: "absolute", top: 8, right: 8, width: 30, height: 30, borderRadius: "50%", background: "rgba(0,0,0,0.65)", border: "none", color: "#fff", fontSize: 16, cursor: "pointer" }}>×</button>
                      </div>
                    ) : (
                      <label style={{ display: "block", border: `2px dashed ${C.greenMid}`, borderRadius: 14, padding: "22px 0", textAlign: "center", background: C.greenLight, cursor: "pointer" }}>
                        <div style={{ fontSize: 24, marginBottom: 4 }}>📸</div>
                        <div style={{ fontSize: 13, fontWeight: 700, color: "#4A9D6E" }}>Add a photo</div>
                        <input type="file" accept="image/*" style={{ display: "none" }} onChange={(e) => {
                          const file = e.target.files?.[0]; if (!file) return;
                          const reader = new FileReader();
                          reader.onload = (ev) => setWellnessPhotoUrl(ev.target!.result as string);
                          reader.readAsDataURL(file);
                          e.target.value = "";
                        }} />
                      </label>
                    )}
                  </div>
                  <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                    <div style={{ fontWeight: 800, fontSize: 15, color: C.text, marginBottom: 4 }}>🤝 Tag a friend</div>
                    <div style={{ fontSize: 12, color: C.sub, marginBottom: 10 }}>Did this with someone? They'll get a notification.</div>
                    <TagPicker value={wellnessTaggedUsers} onChange={setWellnessTaggedUsers} excludeSelfId={user?.id} placeholder="Search by name or @username…" />
                    <div style={{ fontWeight: 800, fontSize: 15, color: C.text, margin: "16px 0 4px" }}>🏢 Tag a business</div>
                    <div style={{ fontSize: 12, color: C.sub, marginBottom: 8 }}>A spa, studio or wellness brand on Livelee — your log shows on their page.</div>
                    <TagPicker businessOnly value={taggedBusinesses} onChange={setTaggedBusinesses} placeholder="Search businesses on Livelee…" max={3} />
                  </div>
                  <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}` }}>
                    <label style={{ fontSize: 11, fontWeight: 700, color: C.sub, display: "block", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.8 }}>Notes</label>
                    <textarea rows={3} style={{ ...iStyle, resize: "none" }} placeholder="How was it? How do you feel?" value={wellnessNotes} onChange={e => setWellnessNotes(e.target.value)} />
                  </div>
                  {doneBtn}
                </div>
              );
            }

            // ── Wellness home: four category boxes, photo & friends, save ──
            return (
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                <div className="funnel-grid">
                  {WL_CATS.map(c => {
                    const here = wellnessActivities.filter(a => wlCatOf(a.type) === c.key || (!wlCatOf(a.type) && (a as any).cat === c.key));
                    const on = here.length > 0;
                    return (
                      <button key={c.key} onClick={() => { setWlSection(c.key); if (typeof window !== "undefined") window.scrollTo(0, 0); }} className="funnel-box"
                        style={{ border: `2px solid ${on ? C.blue : C.greenMid}`, background: on ? "rgba(46,125,84,0.08)" : C.white, minHeight: 160 }}>
                        <span style={{ fontSize: 38 }}>{c.emoji}</span>
                        <span style={{ fontWeight: 900, fontSize: 18, color: C.text }}>{c.label}</span>
                        <span style={{ fontSize: 12, color: on ? "#4A9D6E" : C.sub, fontWeight: 700, textAlign: "center", padding: "0 6px" }}>
                          {c.key === "fasting" && hasFasting ? `${fastingHours || "?"}h fast` : on ? here.map(a => a.type).join(" · ") : c.sub}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <button onClick={() => { setWlSection("extras"); if (typeof window !== "undefined") window.scrollTo(0, 0); }} className="funnel-box"
                  style={{ border: `2px solid ${extrasCount ? C.blue : C.greenMid}`, background: C.white, minHeight: 110 }}>
                  <span style={{ fontWeight: 900, fontSize: 18, color: C.text }}>📸 Add a photo & tag a friend</span>
                  <span style={{ fontSize: 12, color: extrasCount ? "#4A9D6E" : C.sub, fontWeight: 700 }}>
                    {extrasCount ? [wellnessPhotoUrl ? "Photo added" : "", wellnessTaggedUsers.length ? `${wellnessTaggedUsers.length} friend${wellnessTaggedUsers.length === 1 ? "" : "s"} tagged` : "", taggedBusinesses.length ? "Business tagged" : "", wellnessNotes.trim() ? "Notes" : ""].filter(Boolean).join(" · ") : "Photo, friends, a business, notes"}
                  </span>
                </button>
                <SaveErrorBanner />
                <PrivacyToggle />
                <button onClick={handleSave} disabled={loading} style={{ width: "100%", padding: "18px 0", borderRadius: 18, border: "none", background: loading ? C.greenMid : `linear-gradient(135deg,${C.blue},#4A9D6E)`, color: "#fff", fontWeight: 900, fontSize: 17, cursor: loading ? "not-allowed" : "pointer" }}>
                  {loading ? "Saving..." : wellnessActivities.length ? `💾 Save ${wellnessActivities.length} activit${wellnessActivities.length === 1 ? "y" : "ies"} & close` : "💾 Save and close"}
                </button>
              </div>
            );
          })()}

          {/* --- GOAL TAB (REMOVED) ---
              Goals now live exclusively on the profile page (personal
              goals) and on group pages under the Challenges section
              (group goals). The tab here was confusing — goals aren't
              an "activity log" entry, they're a separate construct. */}

        </>) : (

          /* --- SHARE TO FEED --- */
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>

            {/* -- Carousel photo area -- */}
            {feedPhotos.length > 0 ? (
              <div
                style={{ position:"relative",borderRadius:22,overflow:"hidden",background:"#000",aspectRatio:"4 / 5",width:"100%",maxWidth:"min(100%, calc(70vh * 0.8))",margin:"0 auto",touchAction: feedPhotoTypes[carouselIdx] === 'video' ? "auto" : "none",cursor: feedPhotoTypes[carouselIdx] === 'video' ? "default" : "grab" }}
                // Drag up/down to choose which part of the photo shows in the 4:5 frame.
                onPointerDown={e => {
                  if (feedPhotoTypes[carouselIdx] === 'video') return;
                  if ((e.target as HTMLElement).closest('button')) return;
                  const key = feedPhotos[carouselIdx];
                  photoDragRef.current = { y: e.clientY, start: feedPhotoPos[key] ?? 50, h: e.currentTarget.getBoundingClientRect().height, key };
                  try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
                }}
                onPointerMove={e => {
                  const d = photoDragRef.current; if (!d) return;
                  const next = Math.max(0, Math.min(100, d.start - ((e.clientY - d.y) / d.h) * 100 * 1.5));
                  setFeedPhotoPos(p => ({ ...p, [d.key]: next }));
                }}
                onPointerUp={() => { photoDragRef.current = null; }}
                onPointerCancel={() => { photoDragRef.current = null; }}
              >
                {feedPhotoTypes[carouselIdx] === 'video' ? (
                  <video
                    src={feedPhotos[carouselIdx]}
                    controls
                    playsInline
                    style={{ width:"100%",height:"100%",objectFit:"cover",display:"block",background:"#000" }}
                  />
                ) : (
                  <>
                    <img src={feedPhotos[carouselIdx]} draggable={false} style={{ width:"100%",height:"100%",objectFit:"cover",objectPosition:`center ${feedPhotoPos[feedPhotos[carouselIdx]] ?? 50}%`,display:"block",pointerEvents:"none",userSelect:"none" }} alt="" />
                    <div style={{ position:"absolute",top:10,left:10,padding:"5px 10px",borderRadius:99,background:"rgba(0,0,0,0.55)",color:"#fff",fontSize:11,fontWeight:800,pointerEvents:"none" }}>↕ Drag to adjust</div>
                  </>
                )}
                {/* Dots */}
                {feedPhotos.length > 1 && (
                  <div style={{ position:"absolute",bottom:10,left:"50%",transform:"translateX(-50%)",display:"flex",gap:5 }}>
                    {feedPhotos.map((_,i)=>(
                      <button key={i} onClick={()=>setCarouselIdx(i)} style={{ width:i===carouselIdx?20:8,height:8,borderRadius:4,border:"none",background:i===carouselIdx?"#fff":"rgba(255,255,255,0.5)",cursor:"pointer",transition:"width 0.2s",padding:0 }}/>
                    ))}
                  </div>
                )}
                {/* Prev/Next */}
                {carouselIdx > 0 && <button onClick={()=>setCarouselIdx(i=>i-1)} aria-label="Previous photo" style={{ position:"absolute",left:10,top:"50%",transform:"translateY(-50%)",width:32,height:32,borderRadius:"50%",background:"rgba(0,0,0,0.5)",border:"none",color:"#fff",fontSize:18,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",lineHeight:1,paddingBottom:2 }}>‹</button>}
                {carouselIdx < feedPhotos.length-1 && <button onClick={()=>setCarouselIdx(i=>i+1)} aria-label="Next photo" style={{ position:"absolute",right:10,top:"50%",transform:"translateY(-50%)",width:32,height:32,borderRadius:"50%",background:"rgba(0,0,0,0.5)",border:"none",color:"#fff",fontSize:18,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",lineHeight:1,paddingBottom:2 }}>›</button>}
                {/* Remove current */}
                <button onClick={()=>{
                  setFeedPhotos(p=>{ const n=[...p]; n.splice(carouselIdx,1); return n; });
                  setFeedPhotoTypes(t=>{ const n=[...t]; n.splice(carouselIdx,1); return n; });
                  setCarouselIdx(i => Math.max(0, Math.min(i, feedPhotos.length - 2)));
                }} style={{ position:"absolute",top:10,right:10,width:28,height:28,borderRadius:"50%",background:"rgba(0,0,0,0.6)",border:"none",color:"#fff",fontSize:16,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center" }}>×</button>
              </div>
            ) : (
              <label style={{ display:"block",cursor:"pointer" }}>
                <div style={{ border:`2px dashed ${C.greenMid}`,borderRadius:22,aspectRatio:"1/1",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",background:C.greenLight,gap:12 }}>
                  <div style={{ fontSize:56 }}>🎉</div>
                  <div style={{ fontSize:17,fontWeight:800,color:"#4A9D6E" }}>Add Photos or Videos</div>
                  <div style={{ fontSize:13,color:C.sub }}>Tap to upload · Select multiple</div>
                </div>
                <input type="file" accept="image/*,video/*" multiple style={{ display:"none" }} onChange={e=>{
                  ingestMediaFiles(Array.from(e.target.files || []));
                  e.target.value="";
                }} />
              </label>
            )}

            {/* Inline error if a file was rejected (oversize / unsupported type) */}
            {mediaError && (
              <div style={{ padding:"10px 14px",borderRadius:12,background:"#3B1F1F",border:"1.5px solid #B91C1C",color:"#FCA5A5",fontSize:13,fontWeight:600 }}>
                ⚠️ {mediaError}
              </div>
            )}

            {/* Add more button when photos exist */}
            {feedPhotos.length > 0 && (
              <label style={{ display:"flex",alignItems:"center",gap:8,padding:"10px 16px",borderRadius:16,border:`1.5px solid ${C.greenMid}`,background:C.greenLight,cursor:"pointer",justifyContent:"center" }}>
                <span style={{ fontSize:16 }}>?</span>
                <span style={{ fontWeight:700,fontSize:13,color:"#4A9D6E" }}>Add more ({feedPhotos.length} item{feedPhotos.length!==1?"s":""})</span>
                <input type="file" accept="image/*,video/*" multiple style={{ display:"none" }} onChange={e=>{
                  ingestMediaFiles(Array.from(e.target.files || []));
                  e.target.value="";
                }} />
              </label>
            )}

            {/* Caption + details */}
            <div style={{ background: C.white, borderRadius: 22, padding: 20, border: `2px solid ${C.greenMid}`, display: "flex", flexDirection: "column", gap: 14 }}>
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: C.sub, display: "block", marginBottom: 5, textTransform: "uppercase", letterSpacing: 0.8 }}>Caption</label>
                <MentionInput
                  multiline
                  rows={4}
                  style={{ ...iStyle, resize: "none" } as React.CSSProperties}
                  placeholder="Share what you crushed today... 💪"
                  value={caption}
                  onChange={setCaption}
                />
              </div>
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: C.sub, display: "block", marginBottom: 5, textTransform: "uppercase", letterSpacing: 0.8 }}>Tag People</label>
                <TagPicker
                  value={feedTaggedUsers}
                  onChange={setFeedTaggedUsers}
                  excludeSelfId={user?.id}
                  placeholder="Search by name or @username…"
                />
              </div>
              <div>
                <label style={{ fontSize: 11, fontWeight: 700, color: C.sub, display: "block", marginBottom: 5, textTransform: "uppercase", letterSpacing: 0.8 }}>Location</label>
                {user ? (
                  <LocationPicker
                    value={pickedLocation}
                    onChange={(loc) => {
                      setPickedLocation(loc);
                      // Mirror the picked place's name into the legacy text
                      // field. If user clears the picker, leave the text
                      // alone in case they typed something free-form first.
                      if (loc) setLocation(loc.name);
                    }}
                    userId={user.id}
                    defaultCity={(user as any)?.profile?.city || ""}
                  />
                ) : (
                  <input
                    style={iStyle}
                    placeholder="📍 Add location (e.g. Las Vegas, NV)"
                    value={location}
                    onChange={e => setLocation(e.target.value)}
                  />
                )}
              </div>
            </div>

            <button onClick={handlePost} disabled={loading} style={{ width: "100%", padding: "16px 0", borderRadius: 18, border: "none", background: loading?C.greenMid:`linear-gradient(135deg,${C.blue},#4A9D6E)`, color: "#fff", fontWeight: 900, fontSize: 16, cursor: loading?"not-allowed":"pointer" }}>
              {loading?"Posting...":"Post to Feed 🚀"}
            </button>
          </div>
        )}
        </>)}
        </div>{/* end post-main */}
      </div>{/* end post-layout */}

      {/* ── AI Food Scanner modal ───────────────────────────────
           Snap a food photo → AI estimates → user reviews + edits →
           items get pushed into the log AND the photo becomes the
           nutrition log's photo (so the activity card has the meal pic). */}
      {showAIScanner && user && (
        <AIFoodScanner
          userId={user.id}
          onClose={() => setShowAIScanner(false)}
          onResult={(items, photoDataUrl) => {
            // Append AI items to the existing food list (don't replace —
            // user might have already added items manually before scanning)
            setFoodItems(prev => [
              ...prev,
              ...items.map(it => ({
                name: it.name,
                calories: it.calories,
                protein: it.protein,
                carbs: it.carbs,
                fat: it.fat,
                servingSize: it.servingSize,
                qty: it.qty || "1",
              })),
            ]);
            // Photo becomes the nutrition log's photo. Only set if not
            // already set — don't overwrite if user already picked one.
            if (!nutPhoto) setNutPhoto(photoDataUrl);
          }}
        />
      )}

      {/* Template Builder modal — full-screen, controlled by builderOpen.
          Mounting here keeps it overlaid above all other UI. Pre-fills
          Day 1 from the current workout form when launched via "Save
          Current as Template"; empty otherwise. */}
      {user && (
        <TemplateBuilder
          open={builderOpen}
          onClose={() => { setBuilderOpen(false); setBuilderInitialDay1(undefined); }}
          userId={user.id}
          initialDay1={builderInitialDay1}
          onSaved={(saved) => {
            // Insert at the top of the templates list so the user sees
            // their fresh template right away in the existing dropdown
            // (Session 4 will replace this dropdown with a richer Browse
            // Templates flow). Cast back to the local type — Builder
            // returns the V2 shape with `days`; legacy callers expect
            // `exercises` so we surface day-1 there too.
            const local: WorkoutTemplate = {
              id: saved.id,
              name: saved.name,
              description: saved.description,
              cover_emoji: saved.cover_emoji,
              is_public: saved.is_public,
              use_count: saved.use_count,
              days: saved.days as any,
              exercises: (saved.days?.[0]?.exercises as any) || (saved as any).exercises || [],
            };
            setTemplates(t => [local, ...t]);
          }}
        />
      )}
    </div>
  );
}

// Each save remounts the page with fresh state, landing back on the boxes.
export default function PostPage() {
  const [k, setK] = useState(0);
  return <PostPageInner key={k} onDone={() => { setK(x => x + 1); if (typeof window !== "undefined") window.scrollTo(0, 0); }} />;
}
