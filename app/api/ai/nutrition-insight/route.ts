// app/api/ai/nutrition-insight/route.ts
// ─────────────────────────────────────────────────────────────────────────────
// "AI Nutrition Analysis" on the Stats page. It used to call Anthropic straight
// from the browser with no key, so it never worked. Now it runs here, server
// side, for signed-in users only. The prompt is built from numbers only, so a
// caller can't make the model do anything else.
// ─────────────────────────────────────────────────────────────────────────────
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

export const dynamic = "force-dynamic";

const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || "";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";

const num = (v: any) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n) : 0; };

export async function POST(req: NextRequest) {
  try {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    if (!token) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
    const { data: userData, error: userErr } = await admin.auth.getUser(token);
    if (userErr || !userData?.user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (!ANTHROPIC_KEY) return NextResponse.json({ error: "AI not configured" }, { status: 500 });

    const b = await req.json().catch(() => ({}));
    const g = b.goals || {};
    const prompt = `Analyze this athlete's eating data and give 3-4 specific, actionable insights in plain language (no markdown headers, no bullet points that start with -, use short punchy sentences). Keep the total response under 120 words.

Goals: ${num(g.calories)} kcal, ${num(g.protein)}g protein, ${num(g.carbs)}g carbs, ${num(g.fat)}g fat
Actual avg/day: ${num(b.avgCal)} kcal, ${num(b.avgProt)}g protein, ${num(b.avgCarbs)}g carbs, ${num(b.avgFat)}g fat
Days logged: ${num(b.daysLogged)}
Hitting protein goal: ${num(b.proteinPct)}% of days
Hitting calorie goal: ${num(b.caloriePct)}% of days`;

    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: "claude-sonnet-5-5",
        max_tokens: 1500,
        output_config: { effort: "low" },
        system: "You are a concise, encouraging nutrition coach. Give general guidance only, no medical advice.",
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!r.ok) return NextResponse.json({ error: `AI error ${r.status}` }, { status: 502 });
    const j = await r.json();
    const text = (j?.content || []).filter((x: any) => x.type === "text").map((x: any) => x.text).join(" ").trim();
    return NextResponse.json({ text: text || null });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || "unknown" }, { status: 500 });
  }
}
