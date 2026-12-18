"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { CREW_FOCUS, CREW_CARDIO, crewLabel, type CrewFocus } from "@/lib/crew";
import CrewGroup, { crewApi } from "@/components/CrewGroup";

// Your accountability group ("crew"). Shows the crew and its members once
// matched, a "finding your crew" state while waiting, and — for anyone who
// didn't opt in at signup (or joined before the question existed) — the same
// yes / focus / cardio questions with a "Find my crew" button.
//
// How a crew works day to day (shared goal, check-ins, chat) is still being
// designed with Joey. Shown on the Connect page (/rivals) and on /crew.

const C = {
  green: "#1F5F3F", mint: "#4A9D6E", soft: "#7FBF98",
  text: "#EEF3F0", sub: "#9DB0A6", bg: "#0E1311",
  card: "#141B17", card2: "#18211C", line: "#243329", red: "#FCA5A5",
  ghost: "rgba(46,125,84,0.14)",
};

const api = crewApi;

export default function CrewPanel() {
  const { user } = useAuth();
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [focus, setFocus] = useState<CrewFocus | null>(null);
  const [cardio, setCardio] = useState<string | null>(null);

  async function load() {
    const d = await api("crew_get");
    setData(d);
    if (d?.me?.crew_focus) setFocus(d.me.crew_focus);
    if (d?.me?.crew_cardio_type) setCardio(d.me.crew_cardio_type);
  }
  useEffect(() => { if (user) load(); }, [user]);

  async function findCrew() {
    if (!user) return;
    if (!focus) { setErr("Pick what you're focusing on."); return; }
    if (focus === "cardio" && !cardio) { setErr("Pick your main type of cardio."); return; }
    setBusy(true); setErr(null);
    const { error } = await (supabase.from("users") as any).update({
      crew_opt_in: true, crew_focus: focus, crew_cardio_type: focus === "cardio" ? cardio : null,
    }).eq("id", user.id);
    if (error) { setErr("Couldn't save that. Try again."); setBusy(false); return; }
    await api("crew_join_pool");
    await load();
    setBusy(false);
  }

  async function stopLooking() {
    if (!user) return;
    setBusy(true);
    await (supabase.from("users") as any).update({ crew_opt_in: false }).eq("id", user.id);
    await load();
    setBusy(false);
  }

  const chip = (on: boolean, label: string, onClick: () => void, sub?: string) => (
    <button key={label} type="button" aria-pressed={on} onClick={onClick} style={{
      textAlign: "left", border: `1.5px solid ${on ? C.mint : C.line}`, borderRadius: 14, background: on ? C.ghost : C.card,
      padding: "12px 14px", cursor: "pointer", color: C.text, width: "100%", minHeight: 48,
    }}>
      <span style={{ display: "block", fontSize: 15, fontWeight: 800 }}>{label}</span>
      {sub && <span style={{ display: "block", fontSize: 12, color: C.sub, marginTop: 2 }}>{sub}</span>}
    </button>
  );

  const crew = data?.crew;
  const optedIn = !!data?.me?.crew_opt_in;

  return (
    <div style={{ color: C.text }}>

      {!data && <div style={{ color: C.sub, marginTop: 30, textAlign: "center" }}>Loading…</div>}

      {data && crew && <CrewGroup data={data} reload={load} />}

      {data && !crew && optedIn && (
        <div style={{ textAlign: "center", marginTop: 40 }}>
          <div style={{ fontSize: 52 }}>🔎</div>
          <h1 style={{ fontSize: 26, fontWeight: 900, margin: "10px 0 6px" }}>Finding your crew</h1>
          <p style={{ color: C.sub, fontSize: 14.5, lineHeight: 1.5, maxWidth: 380, margin: "0 auto" }}>
            You&apos;re in the pool for a <strong style={{ color: C.text }}>{crewLabel(data.me.crew_focus === "cardio" ? `cardio:${data.me.crew_cardio_type || "other"}` : data.me.crew_focus)}</strong> group.
            We&apos;re pairing you in the background, so you don&apos;t need to stay on this page. We&apos;ll send you a notification as soon as we find 3–5 people chasing the same goal.
          </p>
          <button onClick={stopLooking} disabled={busy} style={{ marginTop: 22, background: "none", border: `1px solid ${C.line}`, color: C.sub, borderRadius: 12, padding: "10px 16px", fontWeight: 700, cursor: "pointer", minHeight: 44 }}>Stop looking</button>
        </div>
      )}

      {data && !crew && !optedIn && (
        <div>
          {data.removed && <div style={{ marginTop: 10, padding: 12, borderRadius: 12, background: "rgba(245,166,35,.08)", border: "1px solid rgba(245,166,35,.3)", color: "#E7D3A8", fontSize: 13 }}>You were moved out of your last group after 2 weeks without a workout. Jump back in below whenever you&apos;re ready.</div>}
          <h1 style={{ fontSize: 28, fontWeight: 900, margin: "10px 0 6px" }}>Get an accountability group</h1>
          <p style={{ color: C.sub, fontSize: 14.5, lineHeight: 1.5 }}>We&apos;ll match you with 3–5 people chasing the same thing. Nobody sees that you signed up, and you can leave anytime.</p>

          <div style={{ fontSize: 16, fontWeight: 850, margin: "22px 0 10px" }}>What are you focusing on?</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {CREW_FOCUS.map((f) => chip(focus === f.id, f.label, () => { setFocus(f.id); if (f.id !== "cardio") setCardio(null); }, f.sub))}
          </div>

          {focus === "cardio" && (
            <>
              <div style={{ fontSize: 16, fontWeight: 850, margin: "22px 0 10px" }}>What kind of cardio?</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 8 }}>
                {CREW_CARDIO.map((c) => chip(cardio === c.id, c.label, () => setCardio(c.id)))}
              </div>
            </>
          )}

          {err && <div role="alert" style={{ color: C.red, fontSize: 13, marginTop: 14 }}>{err}</div>}
          <button onClick={findCrew} disabled={busy} style={{ marginTop: 20, width: "100%", border: "none", borderRadius: 16, padding: 16, fontSize: 16, fontWeight: 850, color: "#fff", background: `linear-gradient(135deg, ${C.green}, ${C.mint})`, cursor: "pointer" }}>
            {busy ? "Finding…" : "Find my crew"}
          </button>
        </div>
      )}
    </div>
  );
}
