"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { profileHref } from "@/lib/profileLink";
import { CREW_FOCUS, CREW_CARDIO, crewLabel, type CrewFocus } from "@/lib/crew";

// Your accountability group ("crew"). Shows the crew and its members once
// matched, a "finding your crew" state while waiting, and — for anyone who
// didn't opt in at signup (or joined before the question existed) — the same
// yes / focus / cardio questions with a "Find my crew" button.
//
// How a crew works day to day (shared goal, check-ins, chat) is still being
// designed with Joey; this page is the landing spot for matches.

const C = {
  green: "#1F5F3F", mint: "#4A9D6E", soft: "#7FBF98",
  text: "#EEF3F0", sub: "#9DB0A6", bg: "#0E1311",
  card: "#141B17", card2: "#18211C", line: "#243329", red: "#FCA5A5",
  ghost: "rgba(46,125,84,0.14)",
};

async function api(action: string, payload: any = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  const r = await fetch("/api/db", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    body: JSON.stringify({ action, payload }),
  });
  return r.json().catch(() => ({}));
}

export default function CrewPage() {
  const { user } = useAuth();
  const router = useRouter();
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
  const members: any[] = data?.members || [];
  const optedIn = !!data?.me?.crew_opt_in;

  return (
    <div style={{ minHeight: "100vh", background: C.bg, color: C.text, maxWidth: 640, margin: "0 auto", padding: "20px 18px 100px" }}>
      <button onClick={() => router.back()} style={{ background: "none", border: "none", color: C.sub, fontSize: 14, fontWeight: 700, cursor: "pointer", padding: "8px 0", minHeight: 40 }}>‹ Back</button>

      {!data && <div style={{ color: C.sub, marginTop: 30, textAlign: "center" }}>Loading…</div>}

      {data && crew && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 800, letterSpacing: 1.2, color: C.soft, textTransform: "uppercase", marginTop: 8 }}>Your accountability group</div>
          <h1 style={{ fontSize: 28, fontWeight: 900, margin: "6px 0 4px" }}>{crew.name || `${crewLabel(crew.crew_key)} Crew`}</h1>
          <div style={{ fontSize: 14, color: C.sub }}>{members.length} {members.length === 1 ? "member" : "members"} · {crewLabel(crew.crew_key)}</div>

          <div style={{ marginTop: 18, background: C.card, border: `1px solid ${C.line}`, borderRadius: 18, overflow: "hidden" }}>
            {members.map((m, i) => {
              const u = m.user || {};
              const href = profileHref(u.username, m.user_id);
              const name = u.full_name || u.username || "Member";
              return (
                <button key={m.user_id} onClick={() => href && router.push(href)} style={{
                  display: "flex", alignItems: "center", gap: 12, width: "100%", textAlign: "left", padding: "12px 14px",
                  background: "transparent", border: "none", borderTop: i ? `1px solid ${C.line}` : "none", color: C.text, cursor: "pointer", minHeight: 64,
                }}>
                  {u.avatar_url
                    ? <img src={u.avatar_url} alt="" style={{ width: 44, height: 44, borderRadius: "50%", objectFit: "cover", flexShrink: 0 }} />
                    : <div style={{ width: 44, height: 44, borderRadius: "50%", background: C.green, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 900, flexShrink: 0 }}>{name.charAt(0).toUpperCase()}</div>}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 15, fontWeight: 800 }}>{name}{m.user_id === user?.id ? <span style={{ color: C.sub, fontWeight: 600 }}> (you)</span> : null}</div>
                    <div style={{ fontSize: 12.5, color: C.sub, marginTop: 2 }}>@{u.username || "member"}{u.city ? ` · ${u.city}` : ""}</div>
                  </div>
                  <span style={{ color: C.sub }}>›</span>
                </button>
              );
            })}
          </div>

          <div style={{ marginTop: 16, padding: 14, borderRadius: 14, background: C.card2, border: `1px solid ${C.line}`, fontSize: 13, color: C.sub, lineHeight: 1.5 }}>
            Group goals, check-ins and crew chat are coming next. For now, tap anyone to see their profile and follow them.
          </div>
        </div>
      )}

      {data && !crew && optedIn && (
        <div style={{ textAlign: "center", marginTop: 40 }}>
          <div style={{ fontSize: 52 }}>🔎</div>
          <h1 style={{ fontSize: 26, fontWeight: 900, margin: "10px 0 6px" }}>Finding your crew</h1>
          <p style={{ color: C.sub, fontSize: 14.5, lineHeight: 1.5, maxWidth: 380, margin: "0 auto" }}>
            You&apos;re in the pool for a <strong style={{ color: C.text }}>{crewLabel(data.me.crew_focus === "cardio" ? `cardio:${data.me.crew_cardio_type || "other"}` : data.me.crew_focus)}</strong> group.
            We&apos;ll match you with 3–5 people and send a notification when it&apos;s ready.
          </p>
          <button onClick={stopLooking} disabled={busy} style={{ marginTop: 22, background: "none", border: `1px solid ${C.line}`, color: C.sub, borderRadius: 12, padding: "10px 16px", fontWeight: 700, cursor: "pointer", minHeight: 44 }}>Stop looking</button>
        </div>
      )}

      {data && !crew && !optedIn && (
        <div>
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
