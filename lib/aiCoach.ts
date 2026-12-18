// AI Coach — shared types + option lists (client and server).
// The intake a user fills in on /workout-plan, the confirmation summary the
// AI writes back, and the plan days it generates.

export type Sex = "male" | "female" | "unspecified";

export interface CoachIntake {
  goal: string;                 // build_muscle | strength | fat_loss | endurance | athletic | general
  trainingFor?: string | null;  // wedding, 5k, …
  eventDate?: string | null;    // yyyy-mm-dd
  planWeeks?: number | null;    // plan length the user picked (null = until their event)
  heightIn?: number | null;
  weightLb?: number | null;
  age?: number | null;
  sex: Sex;
  experience: string;           // new | novice | intermediate | advanced | elite
  days: number;                 // training days a week
  minutes: number;              // per session
  access: string[];
  injuries: string[];
  injuryNotes?: string;
  cuisines: string[];
  proteins: string[];
  carbs: string[];
  diet: string;                 // none, vegetarian, …
  allergies?: string;
  dislikes?: string;
  mealsPerDay: number;
  snacks: number;
  cooking: string;              // prep | quick | love
  budget: string;               // low | mid | high
  eatingOut: string;            // rarely | sometimes | often
  supplements?: string;
  focusNutrients: string[];
  notes?: string;
  photos?: { url: string; kind: string }[];
}

export interface CoachSummary {
  headline: string;
  weeks: number;
  training: string[];
  avoid: { name: string; why: string }[];
  avoidNote?: string;
  foods: string[];
  never: string[];
  targets: { calories: number; protein: number; carbs: number; fat: number };
  micros: { name: string; target: string; why?: string }[];
  split: { day: number; type: "lift" | "cardio" | "rest"; title: string; minutes: number }[]; // day 0 = Monday
  photoNotes?: string;
  phases?: { name: string; weeks: string; focus: string }[]; // roadmap, e.g. weeks "1-4"
}

/** One weekly check-in's notes ("What changed this week"). */
export interface PlanChange { week: number; notes: string[]; at: string }

export interface PlanExercise { name: string; sets: number; reps: string; weight?: string; rest?: string; notes?: string; status?: "swapped" | "added" }
export interface PlanMeal {
  slot: string; name: string; kcal: number; protein: number; carbs: number; fat: number; fiber?: number;
  prep_min?: number; ingredients: string[]; steps: string[];
}
export interface PlanDay {
  date: string;                 // yyyy-mm-dd
  type: "lift" | "cardio" | "rest";
  title: string;
  focus?: string;
  minutes?: number;
  warmup?: string;
  exercises: PlanExercise[];
  cardio?: { type: string; minutes: number; notes?: string }[];
  meals: PlanMeal[];
  tip?: string;
}

export const GOALS = [
  { id: "build_muscle", label: "Build muscle", icon: "💪" },
  { id: "strength", label: "Strength", icon: "🏋️" },
  { id: "fat_loss", label: "Fat loss", icon: "🔥" },
  { id: "endurance", label: "Endurance", icon: "⚡" },
  { id: "athletic", label: "Athletic", icon: "🎯" },
  { id: "general", label: "General health", icon: "🌱" },
];
export const TRAINING_FOR = ["Just getting fit", "5K / 10K", "Half / marathon", "Powerlifting meet", "Bodybuilding show", "Hyrox / CrossFit", "Team sport season", "Hiking trip", "Wedding / event"];
export const EXPERIENCE = [
  { id: "new", label: "New", sub: "Under 6 months" },
  { id: "novice", label: "Novice", sub: "6–12 months" },
  { id: "intermediate", label: "Intermediate", sub: "1–3 years" },
  { id: "advanced", label: "Advanced", sub: "3–5 years" },
  { id: "elite", label: "Elite", sub: "5+ years" },
];
export const ACCESS = ["Full gym", "Home dumbbells", "Barbell + rack at home", "Bodyweight only", "Resistance bands", "Pool", "Bike", "Track", "Treadmill", "Rower", "Sauna", "Cold plunge"];
export const INJURIES = ["None", "Lower back", "Upper back / neck", "Shoulder", "Elbow", "Wrist", "Hip", "Knee", "Ankle / foot", "Other"];
export const CUISINES = ["Mexican", "Italian", "Asian", "Japanese", "Mediterranean", "American / BBQ", "Indian", "Middle Eastern", "Caribbean", "Southern / soul food", "Korean", "Thai"];
export const PROTEINS = ["Chicken", "Beef", "Eggs", "Turkey", "Pork", "Fish", "Shrimp", "Greek yogurt / dairy", "Tofu / tempeh", "Beans / lentils", "Protein powder"];
export const CARBS = ["Rice", "Tortillas", "Pasta", "Potatoes", "Sweet potatoes", "Oats", "Bread / bagels", "Quinoa", "Fruit", "Veggies"];
export const DIETS = ["No restrictions", "Vegetarian", "Vegan", "Pescatarian", "Keto / low carb", "Gluten free", "Dairy free", "Halal", "Kosher"];
export const FOCUS_NUTRIENTS = ["Gut health / fiber", "Iron", "Vitamin D", "Calcium", "Lower sodium", "Blood sugar", "Energy", "Heart health", "Recovery / inflammation"];
export const COOKING = [{ id: "prep", label: "Meal prep once a week" }, { id: "quick", label: "Quick meals (15 min)" }, { id: "love", label: "I like to cook" }];
export const BUDGET = [{ id: "low", label: "Under $75 / wk" }, { id: "mid", label: "$75–150 / wk" }, { id: "high", label: "$150+ / wk" }];
export const EATING_OUT = [{ id: "rarely", label: "Rarely" }, { id: "sometimes", label: "1–3× a week" }, { id: "often", label: "4+ a week" }];

export const PLAN_LENGTHS = [4, 8, 12, 16];
/** Weeks from start to an event date (rounded up), capped 1–52. */
export function weeksUntil(eventDate: string | null | undefined, from = new Date()) {
  if (!eventDate) return null;
  const ms = new Date(eventDate + "T12:00:00").getTime() - from.getTime();
  return Math.max(1, Math.min(52, Math.ceil(ms / (7 * 86400000))));
}
/** Which week of the plan a date falls in (1-based). */
export function weekOfPlan(startDate: string, today: string) {
  const d = (new Date(today + "T12:00:00").getTime() - new Date(startDate + "T12:00:00").getTime()) / 86400000;
  return Math.floor(d / 7) + 1;
}

export const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** yyyy-mm-dd in local time. */
export function localDate(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
/** Monday (0) … Sunday (6) for a yyyy-mm-dd. */
export function dowOf(iso: string) { return (new Date(iso + "T12:00:00").getDay() + 6) % 7; }
export function addDays(iso: string, n: number) { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return localDate(d); }

/** Combine a week's ingredients into one grocery list (de-duplicated text). */
export function groceryList(days: PlanDay[]): string[] {
  const seen = new Map<string, string>();
  days.forEach((d) => (d.meals || []).forEach((m) => (m.ingredients || []).forEach((ing) => {
    const key = ing.toLowerCase().replace(/^[\d\s./¼½¾⅓⅔-]+(cups?|tbsp|tsp|oz|lb|g|large|medium|small|cloves?|slices?)?\s*/i, "").trim();
    if (key && !seen.has(key)) seen.set(key, ing);
  })));
  return Array.from(seen.values());
}
