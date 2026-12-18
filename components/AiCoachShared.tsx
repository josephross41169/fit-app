"use client";
// Shared AI Coach pieces used by /workout-plan and the Post page.
import { useState } from "react";
import { supabase } from "@/lib/supabase";

const C = {
  card: "#141B17", card2: "#18211C", line: "#243329", line2: "#2E3D33", sub: "#9DB0A6", soft: "#7FBF98",
};

export async function coachApi(action: string, payload: any = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetch("/api/ai/coach", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    body: JSON.stringify({ action, ...payload }),
  });
  return r.json().catch(() => ({ error: "Something went wrong. Try again." }));
}

// ── Meal card with recipe ────────────────────────────────────────────────────
export function MealCard({ m, right }: { m: any; right?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 14, padding: 12, marginTop: 8 }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11.5, color: C.sub, fontWeight: 700 }}>{m.slot}{m.prep_min ? ` · ${m.prep_min} min` : ""}</div>
          <div style={{ fontSize: 15, fontWeight: 800, marginTop: 1 }}>{m.name}</div>
          <div style={{ fontSize: 12.5, color: C.sub, marginTop: 2 }}>{m.kcal} kcal · P {m.protein} · C {m.carbs} · F {m.fat}{m.fiber ? ` · fiber ${m.fiber}` : ""}</div>
        </div>
        {right}
      </div>
      {(m.ingredients?.length || m.steps?.length) ? (
        <button type="button" onClick={() => setOpen((o) => !o)} style={{ marginTop: 8, border: `1px solid ${C.line2}`, background: C.card2, color: C.soft, borderRadius: 9, padding: "6px 11px", fontSize: 12.5, fontWeight: 800, cursor: "pointer" }}>
          📖 {open ? "Hide recipe" : "Recipe"}
        </button>
      ) : null}
      {open && (
        <div style={{ marginTop: 10, fontSize: 13.5, lineHeight: 1.6, color: "#C9D3CD" }}>
          <div style={{ fontSize: 12, color: C.sub, fontWeight: 800 }}>Ingredients</div>
          <ul style={{ margin: "4px 0 8px", paddingLeft: 18 }}>{(m.ingredients || []).map((x: string, i: number) => <li key={i}>{x}</li>)}</ul>
          <div style={{ fontSize: 12, color: C.sub, fontWeight: 800 }}>Steps</div>
          <ol style={{ margin: "4px 0 0", paddingLeft: 18 }}>{(m.steps || []).map((x: string, i: number) => <li key={i}>{x}</li>)}</ol>
        </div>
      )}
    </div>
  );
}

