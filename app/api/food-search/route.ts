// Food library search (FIT-74).
//
// GET /api/food-search?q=chicken
//
// Looks the term up in the USDA FoodData Central database (free, public
// domain): the "Survey (FNDDS)", "Foundation" and "SR Legacy" sets, which
// hold everyday prepared foods like "Chicken breast, grilled" or "Chicken,
// fried" with full nutrition facts. Every result's numbers are PER 100 g,
// plus the common portions USDA lists for it ("1 breast", "1 cup"…), so the
// app can scale to whatever amount the person ate (oz, g, lb, portions).
//
// Key (free from https://fdc.nal.usda.gov/api-key-signup): USDA_API_KEY in Vercel,
// or a row in the Supabase table integration_keys (provider "usda", client_id = key).
// Without it the shared DEMO_KEY is used, which only allows a few searches an hour.

import { NextRequest } from "next/server";
import { admin } from "@/lib/wearables";

export const runtime = "nodejs";

const ALLOWED_ORIGINS = new Set([
  "capacitor://localhost", "ionic://localhost", "http://localhost", "https://localhost",
  "https://liveleeapp.com", "https://www.liveleeapp.com",
]);
function corsHeaders(req: NextRequest): Record<string, string> {
  const origin = req.headers.get("origin") || "";
  return {
    "Access-Control-Allow-Origin": ALLOWED_ORIGINS.has(origin) ? origin : "capacitor://localhost",
    "Vary": "Origin",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
    "Access-Control-Max-Age": "86400",
  };
}
export async function OPTIONS(req: NextRequest) {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

export type LibraryFood = {
  id: string;
  name: string;
  brand: string;
  /** Per 100 g */
  calories: number; protein: number; carbs: number; fat: number;
  /** Common portions, in grams */
  portions: { label: string; grams: number }[];
  source: "usda";
};

// USDA nutrient numbers
const KCAL = [1008, 2047, 2048], PROTEIN = 1003, CARBS = 1005, FAT = 1004;

function nutrient(list: any[], ids: number[]): number {
  for (const id of ids) {
    const n = list.find((x: any) => x.nutrientId === id || x.nutrientNumber === String(id));
    if (n && typeof n.value === "number") return n.value;
  }
  return 0;
}

// "CHICKEN, BROILERS OR FRYERS, BREAST" → "Chicken, broilers or fryers, breast"
function tidy(name: string): string {
  const s = String(name || "").trim();
  if (s && s === s.toUpperCase()) return s.charAt(0) + s.slice(1).toLowerCase();
  return s;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// ── Ranking ──────────────────────────────────────────────────────────────────
// USDA returns results in its own order, which often puts odd items first
// ("Chicken feet", "Chicken fillet" for a salmon search). We re-order so the
// everyday version of what was typed comes first.
const COMMON = /\b(breast|thigh|grilled|baked|roasted|broiled|boiled|steamed|scrambled|fried|cooked|plain|whole|raw|fresh|lean|ground|white|brown|nonfat|low ?fat|2%|skinless|boneless|fillet|steak|regular)\b/;
const ODD = /(^\w+ skin\b)|\b(?:ns as to|salad|rolls?\b|babyfood|baby food|infant|toddler|feet|tail|skin only|giblets|gizzard|liver|neck|back|wing tip|canned in|dehydrated|freeze-dried|imitation|substitute|meatless|vegetarian|dry mix|powder|pudding|stuffed|loaf|cornbread|soup|biryani|enchilada|pie|casserole|sandwich|wrap|nuggets?|patty|patties|tartare|teriyaki|pilaf|dressing|croquette|raisins|nectar|flour|noodles?|cakes?|milk|paper|chips|split|burrito|kiev|curry|breaded|cereal|bar|juice|crackers?|bread|cookies?|muffin|syrup|sauce|gravy|dip|spread|drink|beverage|frozen dessert|ice cream|candy|chocolate|pastry|lomi)\b/;
function words(s: string) { return s.toLowerCase().replace(/[^a-z0-9%\s]/g, " ").split(/\s+/).filter(Boolean); }
function stem(w: string) { return w.replace(/(es|s)$/, ""); }
const CATEGORY = new Set(["fish", "beef", "pork", "lamb", "cheese", "turkey", "chicken", "egg", "nut", "seed", "bean", "rice", "pasta", "bread", "milk", "yogurt"]);
function rank(name: string, q: string): number {
  const n = name.toLowerCase();
  const nwList = words(n).map(stem);
  const nw = new Set(nwList);
  const qw = words(q).map(stem).filter(w => w.length > 1);
  if (!qw.length) return 0;
  const ql = q.toLowerCase();
  let score = 0;
  const hits = qw.filter(w => nw.has(w)).length;
  score += hits * 12;
  if (hits === qw.length) score += 30;
  // The main food (the word typed that isn't a cooking word).
  const main = qw.find(w => !COMMON.test(w)) || qw[0];
  if (!nw.has(main)) score -= 20;
  // USDA's plain entries read "Rice, white, cooked" / "Fish, salmon, grilled".
  const segs = n.split(",").map(x => words(x).map(stem));
  if (segs[0]?.[0] === main && segs[0].length === 1) score += 22;          // "Rice, …"
  else if (segs[0]?.[0] === main) score += 12;                              // "Chicken breast, …"
  else if (segs[0]?.length === 1 && CATEGORY.has(segs[0][0]) && segs[1]?.[0] === main) score += 20; // "Fish, salmon, …"
  else if (segs.length === 1 && nwList.length > 1) score -= 10;             // "Pepper steak", "Orange chicken" — a dish
  // Odd / processed items sink unless that's what was typed.
  const odd = n.match(new RegExp(ODD.source, "g")) || [];
  if (odd.some(m => !ql.includes(m.trim().replace(/s$/, "")))) score -= 25;
  score += Math.min(3, (n.match(new RegExp(COMMON.source, "g")) || []).length) * 4;
  if (/\bbreast\b/.test(n)) score += 14;   // the cut most people log
  score -= Math.max(0, n.split(",").length - 3) * 3;
  score -= n.length * 0.05;
  return score;
}

// The key can also live in Supabase (table integration_keys, provider "usda"),
// so it can be set without Vercel.
let cachedKey: { at: number; key: string | null } | null = null;
async function usdaKeyFromSupabase(): Promise<string | null> {
  if (cachedKey && Date.now() - cachedKey.at < 10 * 60 * 1000) return cachedKey.key;
  let key: string | null = null;
  try {
    const { data } = await admin().from("integration_keys").select("client_id").eq("provider", "usda").maybeSingle();
    key = data?.client_id || null;
  } catch { /* table not there yet */ }
  cachedKey = { at: Date.now(), key };
  return key;
}

export async function GET(req: NextRequest) {
  const headers = { ...corsHeaders(req), "Content-Type": "application/json" };
  const q = (req.nextUrl.searchParams.get("q") || "").trim().slice(0, 80);
  if (q.length < 2) return new Response(JSON.stringify({ foods: [] }), { headers });

  const key = process.env.USDA_API_KEY || (await usdaKeyFromSupabase()) || "DEMO_KEY";
  try {
    const r = await fetch(`https://api.nal.usda.gov/fdc/v1/foods/search?api_key=${encodeURIComponent(key)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: q,
        dataType: ["Survey (FNDDS)", "Foundation", "SR Legacy"],
        pageSize: 200,
      }),
      // Same search → same answer; let Vercel cache it for a day.
      next: { revalidate: 86400 },
    } as any);
    if (!r.ok) {
      return new Response(JSON.stringify({ foods: [], error: r.status === 429 ? "busy" : "unavailable" }), { status: 200, headers });
    }
    const data = await r.json();
    const seen = new Set<string>();
    const foods: LibraryFood[] = [];
    for (const f of data.foods || []) {
      const name = tidy(f.description);
      const k = name.toLowerCase();
      if (!name || seen.has(k)) continue;
      const list = Array.isArray(f.foodNutrients) ? f.foodNutrients : [];
      const calories = Math.round(nutrient(list, KCAL));
      const protein = round1(nutrient(list, [PROTEIN]));
      const carbs = round1(nutrient(list, [CARBS]));
      const fat = round1(nutrient(list, [FAT]));
      if (!calories && !protein && !carbs && !fat) continue;
      const portions: { label: string; grams: number }[] = [];
      for (const m of Array.isArray(f.foodMeasures) ? f.foodMeasures : []) {
        const g = Number(m.gramWeight);
        const label = String(m.disseminationText || "").trim();
        if (!g || !label || /quantity not specified/i.test(label)) continue;
        if (portions.some(p => p.label === label)) continue;
        portions.push({ label, grams: Math.round(g * 10) / 10 });
        if (portions.length >= 6) break;
      }
      seen.add(k);
      foods.push({ id: String(f.fdcId), name, brand: "", calories, protein, carbs, fat, portions, source: "usda" });
    }
    // Most likely match first: the food the person typed, in its everyday
    // form ("Fish, salmon, grilled" before "Chicken fillet, grilled").
    foods.sort((a, b) => rank(b.name, q) - rank(a.name, q));
    foods.splice(12);
    return new Response(JSON.stringify({ foods }), {
      headers: { ...headers, "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" },
    });
  } catch {
    return new Response(JSON.stringify({ foods: [], error: "unavailable" }), { status: 200, headers });
  }
}
