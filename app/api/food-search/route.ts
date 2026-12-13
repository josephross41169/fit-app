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
        pageSize: 25,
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
      if (foods.length >= 12) break;
    }
    return new Response(JSON.stringify({ foods }), {
      headers: { ...headers, "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800" },
    });
  } catch {
    return new Response(JSON.stringify({ foods: [], error: "unavailable" }), { status: 200, headers });
  }
}
