"use client";
// ─── Couples challenge (Couples tab on the Rivals page) ─────────────────────
// Setup → invite a partner → they accept → starts 12 AM next day.
// Daily: 1 cardio + 1 lifting + 1 wellness task, checked off from both
// partners' logs (tap a task to see who did what). Photos every day →
// at the end the couple picks photos for a shareable collage, and there's
// a film-strip day-by-day recap.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "@/lib/supabase";
import { compressImage } from "@/lib/compressImage";
import { CC_ACCESS, CC_INTENSITIES, CC_LENGTHS, collageGrid, type AccessId, type Intensity } from "@/lib/coupleChallenges";
import NameLink from "@/components/NameLink";

const G = {
  bg: "#0E1311", card: "#161D19", border: "#1E3D34", line: "#22302A", accent: "#4A9D6E", light: "#7FBF98",
  green: "#1F5F3F", header: "#2E6B4C", gold: "#F5A623", text: "#F0F0F0", sub: "#9CA3AF", soft: "#C9D3CD",
};
const btn = (primary = true, disabled = false): React.CSSProperties => ({
  display: "flex", alignItems: "center", justifyContent: "center", gap: 6, width: "100%", padding: "12px 0", borderRadius: 12,
  border: primary ? "none" : `1.5px solid ${G.accent}`, background: primary ? G.green : "transparent", color: primary ? "#fff" : G.light,
  fontWeight: 800, fontSize: 14, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.55 : 1,
});
const secH: React.CSSProperties = { fontSize: 11, fontWeight: 800, color: G.sub, letterSpacing: ".06em", textTransform: "uppercase", display: "flex", alignItems: "center" };
const sec: React.CSSProperties = { background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 16, padding: "12px 13px", marginTop: 10 };

async function api(action: string, payload: any = {}): Promise<any> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  } catch {}
  try {
    const res = await fetch("/api/db", { method: "POST", headers, body: JSON.stringify({ action, payload: { ...payload, tz: new Date().getTimezoneOffset() } }) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok && !json.error) json.error = "Something went wrong. Try again.";
    return json;
  } catch { return { error: "Couldn't reach the server. Try again." }; }
}

type U = { id: string; username: string; full_name: string | null; avatar_url: string | null };
const nameOf = (u?: U | null) => u?.full_name || u?.username || "Partner";
const first = (u?: U | null) => nameOf(u).split(" ")[0];
const fmtDate = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
const fmtLong = (d: string) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const fmtNum = (v: number, unit: string) => {
  const n = unit === "mi" ? Math.round(v * 10) / 10 : Math.round(v);
  return `${n.toLocaleString("en-US")}${unit === "steps" || unit === "reps" ? "" : " " + unit}`;
};

function Avatar({ u, size = 30, ring }: { u?: U | null; size?: number; ring?: string }) {
  const nm = nameOf(u);
  return (
    <span style={{ width: size, height: size, borderRadius: "50%", overflow: "hidden", flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center",
      background: "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: "#fff", fontWeight: 800, fontSize: Math.round(size * 0.38), border: ring ? `2px solid ${ring}` : undefined }}>
      {u?.avatar_url ? <img src={u.avatar_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : nm.split(" ").map(x => x[0]).join("").slice(0, 2).toUpperCase()}
    </span>
  );
}
function Pair({ a, b, size = 34, ring = G.bg }: { a?: U | null; b?: U | null; size?: number; ring?: string }) {
  return <span style={{ display: "inline-flex" }}><Avatar u={a} size={size} ring={ring} /><span style={{ marginLeft: -Math.round(size * 0.3) }}><Avatar u={b} size={size} ring={ring} /></span></span>;
}

function Portal({ children }: { children: React.ReactNode }) {
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(true), []);
  return ok ? createPortal(children, document.body) : null;
}
function Sheet({ title, onClose, children, footer, bg = G.bg }: { title?: string; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; bg?: string }) {
  useEffect(() => { const o = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = o; }; }, []);
  return (
    <Portal>
      <div style={{ position: "fixed", inset: 0, zIndex: 9500, background: "rgba(0,0,0,.6)", display: "flex", justifyContent: "center" }} onClick={onClose}>
        <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 560, height: "100%", background: bg, color: G.text, display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", alignItems: "center", padding: "calc(env(safe-area-inset-top, 0px) + 12px) 16px 10px", borderBottom: `1px solid ${G.line}` }}>
            <button onClick={onClose} style={{ background: "none", border: "none", color: G.light, fontWeight: 800, fontSize: 15, cursor: "pointer", padding: 0 }}>‹ Back</button>
            {title && <b style={{ margin: "0 auto", fontSize: 15, paddingRight: 44 }}>{title}</b>}
          </div>
          <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px 20px" }}>{children}</div>
          {footer && <div style={{ padding: "10px 16px calc(env(safe-area-inset-bottom, 0px) + 12px)", borderTop: `1px solid ${G.line}`, background: bg }}>{footer}</div>}
        </div>
      </div>
    </Portal>
  );
}

// ── Task row (same pattern as group challenges): progress bar + tap for who did what ──
function TaskRow({ t, users, open, onToggle, past, me, onCheck }: { t: any; users: Record<string, U>; open: boolean; onToggle: () => void; past?: boolean; me?: string; onCheck?: () => void }) {
  const mine = t.manual && me ? t.contrib.find((c: any) => c.userId === me) : null;
  const valueText = t.mode === "each" ? `${t.value} / 2` : `${fmtNum(t.value, t.unit)} / ${fmtNum(t.target, t.unit)}`;
  const color = t.done ? G.light : past ? G.gold : G.text;
  return (
    <div>
      <div onClick={onToggle} role="button" style={{ display: "flex", alignItems: "center", gap: 10, padding: "9px 0", cursor: "pointer" }}>
        <span style={{ fontSize: 19, width: 24, textAlign: "center" }}>{t.emoji}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14 }}>{t.label}</div>
          <div style={{ height: 6, background: G.line, borderRadius: 9, overflow: "hidden", marginTop: 5 }}>
            <i style={{ display: "block", height: "100%", width: `${Math.round(t.progress * 100)}%`, background: !t.done && past ? G.gold : G.accent, borderRadius: 9 }} />
          </div>
        </div>
        <b style={{ fontSize: 13, whiteSpace: "nowrap", color }}>{valueText}{t.done ? " ✓" : ""}</b>
        <span style={{ color: G.sub, fontSize: 12, width: 12, textAlign: "center" }}>{open ? "▴" : "▾"}</span>
      </div>
      {open && (
        <div style={{ background: G.bg, borderRadius: 10, padding: "4px 10px", margin: "0 0 8px" }}>
          {t.contrib.map((c: any, i: number) => (
            <div key={c.userId} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", fontSize: 13, color: c.value ? G.text : G.sub }}>
              <b style={{ width: 14, color: i === 0 && c.value ? G.gold : G.soft }}>{i + 1}</b>
              <Avatar u={users[c.userId]} size={24} />
              <span style={{ flex: 1 }}>{first(users[c.userId])}</span>
              <b>{t.manual ? (c.done ? "Done ✓" : "Not yet") : <>{fmtNum(c.value, t.unit)}{t.mode === "each" && c.done ? " ✓" : ""}</>}</b>
            </div>
          ))}
          <div style={{ fontSize: 11, color: G.sub, paddingBottom: 4 }}>
            {t.manual ? "Each of you taps when you've done it." : t.mode === "combined" ? "Your amounts add up." : t.mode === "each" ? "Each of you needs to hit it." : "One log counts for both of you."}
          </div>
        </div>
      )}
      {mine && onCheck && (
        <button onClick={onCheck} style={{ display: "block", width: "100%", margin: "0 0 8px", padding: "9px 0", borderRadius: 10, cursor: "pointer", fontWeight: 800, fontSize: 13,
          border: `1.5px solid ${G.accent}`, background: mine.done ? G.green : "transparent", color: mine.done ? "#fff" : G.light }}>
          {mine.done ? "✓ You did your part · tap to undo" : "Tap when you've done yours"}
        </button>
      )}
    </div>
  );
}

// ── Collage: photos grid + Livelee footer, drawn on a canvas ──
function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = rej; i.src = src; });
}
async function buildCollage(urls: string[]): Promise<Blob | null> {
  const { count, cols, rows } = collageGrid(urls.length);
  if (!count) return null;
  const W = 1080, gap = 4, cell = (W - gap * (cols - 1)) / cols, gridH = cell * rows + gap * (rows - 1), FH = 150;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = Math.round(gridH + FH);
  const x = cv.getContext("2d"); if (!x) return null;
  x.fillStyle = "#0B110E"; x.fillRect(0, 0, cv.width, cv.height);
  const imgs = await Promise.all(urls.slice(0, count).map(u => loadImg(u).catch(() => null)));
  imgs.forEach((im, i) => {
    const cx = (i % cols) * (cell + gap), cy = Math.floor(i / cols) * (cell + gap);
    if (!im) { x.fillStyle = "#1A2420"; x.fillRect(cx, cy, cell, cell); return; }
    const s = Math.max(cell / im.width, cell / im.height), w = im.width * s, h = im.height * s;
    x.save(); x.beginPath(); x.rect(cx, cy, cell, cell); x.clip();
    x.drawImage(im, cx + (cell - w) / 2, cy + (cell - h) / 2, w, h); x.restore();
  });
  // Footer: logo · Livelee · Live well, together. — centered, text on one baseline
  const logo = await loadImg("/logo-icon.svg").catch(() => null);
  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  const L = 60, g1 = 18, g2 = 16;
  x.font = `700 48px ${font}`; const w1 = x.measureText("Livelee").width;
  x.font = `400 34px ${font}`; const w2 = x.measureText("Live well, together.").width;
  const total = (logo ? L + g1 : 0) + w1 + g2 + w2;
  let px = (W - total) / 2; const mid = gridH + FH / 2;
  if (logo) {
    x.save(); x.beginPath(); (x as any).roundRect ? (x as any).roundRect(px, mid - L / 2, L, L, 14) : x.rect(px, mid - L / 2, L, L); x.clip();
    x.drawImage(logo, px, mid - L / 2, L, L); x.restore(); px += L + g1;
  }
  const base = mid + 16;
  x.textBaseline = "alphabetic";
  x.fillStyle = "#F0F0F0"; x.font = `700 48px ${font}`; x.fillText("Livelee", px, base); px += w1 + g2;
  x.fillStyle = "#9CA3AF"; x.font = `400 34px ${font}`; x.fillText("Live well, together.", px, base);
  return await new Promise(r => cv.toBlob(b => r(b), "image/png"));
}
const isNative = () => { try { return !!(window as any).Capacitor?.isNativePlatform?.(); } catch { return false; } };
const isMobile = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
async function blobToBase64(b: Blob): Promise<string> {
  return await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] || ""); r.onerror = rej; r.readAsDataURL(b); });
}
async function shareBlob(blob: Blob, name: string, title: string): Promise<"done" | "fallback"> {
  if (isNative()) {
    try {
      const [{ Filesystem, Directory }, { Share }] = await Promise.all([import("@capacitor/filesystem"), import("@capacitor/share")]);
      const saved = await Filesystem.writeFile({ path: name, data: await blobToBase64(blob), directory: Directory.Cache });
      await Share.share({ title, files: [saved.uri] });
      return "done";
    } catch (e: any) { if (/cancel/i.test(String(e?.message || e))) return "done"; }
  }
  const file = new File([blob], name, { type: "image/png" });
  const nav = navigator as any;
  if (typeof nav.canShare === "function" && nav.canShare({ files: [file] })) {
    try { await nav.share({ files: [file], title }); return "done"; } catch (e: any) { if (e?.name === "AbortError") return "done"; }
  }
  return "fallback";
}

function autoPick(photos: any[]): string[] {
  if (!photos.length) return [];
  const target = photos.length >= 9 ? 9 : collageGrid(photos.length).count;
  const byDay: Record<number, any[]> = {};
  photos.forEach(p => { (byDay[p.day_num] = byDay[p.day_num] || []).push(p); });
  const days = Object.keys(byDay).map(Number).sort((a, b) => a - b);
  const out: string[] = [];
  for (let round = 0; out.length < target && round < 50; round++) {
    for (const d of days) { const ph = byDay[d][round]; if (ph && out.length < target) out.push(ph.id); }
  }
  return out;
}

// ── Full-screen photo viewer (swipe / arrows) ──
function Viewer({ list, start, users, onClose }: { list: any[]; start: number; users: Record<string, U>; onClose: () => void }) {
  const [i, setI] = useState(start);
  const touch = useRef<number | null>(null);
  const go = useCallback((d: number) => setI(x => Math.max(0, Math.min(list.length - 1, x + d))), [list.length]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "ArrowLeft") go(-1); if (e.key === "ArrowRight") go(1); if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, [go, onClose]);
  const p = list[i]; if (!p) return null;
  const u = users[p.user_id];
  return (
    <Portal>
      <div style={{ position: "fixed", inset: 0, zIndex: 9800, background: "#000", color: "#fff", display: "flex", flexDirection: "column" }}
        onTouchStart={e => { touch.current = e.touches[0].clientX; }}
        onTouchEnd={e => { if (touch.current == null) return; const dx = e.changedTouches[0].clientX - touch.current; touch.current = null; if (Math.abs(dx) > 40) go(dx < 0 ? 1 : -1); }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "calc(env(safe-area-inset-top, 0px) + 12px) 16px 8px" }}>
          <Avatar u={u} size={32} />
          <div style={{ minWidth: 0 }}><div style={{ fontWeight: 800, fontSize: 14 }}><NameLink username={u?.username} userId={u?.id}>{first(u)}</NameLink></div>
            <div style={{ fontSize: 12, color: G.sub }}>Day {p.day_num} · {fmtTime(p.created_at)}</div></div>
          <span style={{ marginLeft: "auto", fontSize: 12, color: G.sub }}>{i + 1} of {list.length}</span>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", color: "#fff", fontSize: 24, cursor: "pointer", marginLeft: 12 }}>✕</button>
        </div>
        <div style={{ flex: 1, position: "relative", display: "flex", alignItems: "center", justifyContent: "center", minHeight: 0 }}>
          <img src={p.url} alt="" style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain" }} />
          {i > 0 && <button onClick={() => go(-1)} aria-label="Previous" style={{ position: "absolute", left: 8, top: "50%", transform: "translateY(-50%)", width: 40, height: 40, borderRadius: "50%", border: "none", background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 22, cursor: "pointer" }}>‹</button>}
          {i < list.length - 1 && <button onClick={() => go(1)} aria-label="Next" style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", width: 40, height: 40, borderRadius: "50%", border: "none", background: "rgba(0,0,0,.45)", color: "#fff", fontSize: 22, cursor: "pointer" }}>›</button>}
        </div>
        <div style={{ padding: "10px 16px calc(env(safe-area-inset-bottom, 0px) + 16px)", minHeight: 40, fontSize: 14, color: "#E5E7EB" }}>{p.caption || ""}</div>
      </div>
    </Portal>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
export default function CoupleChallenge() {
  const [data, setData] = useState<any>(null);
  const [setupNeeded, setSetupNeeded] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [showRecap, setShowRecap] = useState(false);
  const [viewer, setViewer] = useState<{ list: any[]; start: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await api("cc_get");
    if (r.setup_needed) { setSetupNeeded(true); setData({}); return; }
    if (!r.error) setData(r);
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const v = () => { if (document.visibilityState === "visible") load(); };
    document.addEventListener("visibilitychange", v); return () => document.removeEventListener("visibilitychange", v);
  }, [load]);

  if (!data || setupNeeded) return null;
  const users: Record<string, U> = data.users || {};
  const me: string = data.me;
  const cur = data.current;

  async function respond(id: string, accept: boolean) {
    setBusy(true); const r = await api("cc_respond", { id, accept }); setBusy(false);
    if (r.error) alert(r.error); load();
  }
  async function cancel(msg: string) {
    if (!cur || !confirm(msg)) return;
    await api("cc_cancel", { id: cur.id }); load();
  }

  const showStart = !cur || cur.phase === "ended";
  return (
    <div style={{ maxWidth: 540, margin: "0 auto 18px", color: G.text }}>
      {(data.incoming || []).map((c: any) => <InviteCard key={c.id} c={c} users={users} busy={busy} onRespond={respond} />)}

      {cur?.status === "invited" && (
        <div style={sec}>
          <div style={secH}>Couples challenge</div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 10 }}>
            <Pair a={users[cur.inviter_id]} b={users[cur.partner_id]} size={40} ring={G.card} />
            <div style={{ minWidth: 0 }}><div style={{ fontWeight: 800 }}>Invite sent to {first(users[cur.partner_id])}</div>
              <div style={{ fontSize: 12.5, color: G.sub }}>{cur.days} days · {CC_INTENSITIES.find(x => x.id === cur.intensity)?.label}. It starts at 12 AM after they accept.</div></div>
          </div>
          <button onClick={() => cancel("Cancel this invite?")} style={{ ...btn(false), marginTop: 12 }}>Cancel invite</button>
        </div>
      )}

      {cur?.status === "active" && cur.phase === "upcoming" && (
        <>
          <Header cur={cur} users={users} />
          <div style={{ ...sec, textAlign: "center", fontSize: 14 }}>
            <div style={{ fontSize: 26 }}>⏳</div>
            <div style={{ fontWeight: 800, marginTop: 4 }}>Day 1 starts at 12:00 AM</div>
            <div style={{ color: G.sub, fontSize: 13, marginTop: 2 }}>Your first three tasks show up here on {fmtLong(cur.start_date)}.</div>
          </div>
          <button onClick={() => cancel("End this couples challenge before it starts?")} style={{ background: "none", border: "none", color: "#FCA5A5", fontSize: 12, cursor: "pointer", display: "block", margin: "10px auto 0" }}>End challenge</button>
        </>
      )}

      {cur?.status === "active" && cur.phase === "live" && (
        <Daily cur={cur} me={me} users={users} reload={load} onViewer={setViewer} onRecap={() => setShowRecap(true)}
          onQuit={() => cancel("Quit this couples challenge? It ends for both of you.")} />
      )}

      {cur?.status === "active" && cur.phase === "ended" && (
        <Finale cur={cur} me={me} users={users} onPick={() => setShowPicker(true)} onRecap={() => setShowRecap(true)}
          onDone={async () => { await api("cc_cancel", { id: cur.id }); load(); }} />
      )}

      {showStart && !cur && (
        <div style={{ textAlign: "center", padding: "18px 6px 6px" }}>
          <div style={{ fontSize: 44 }}>💞</div>
          <div style={{ fontSize: 22, fontWeight: 900, marginTop: 6 }}>Train together as a couple</div>
          <div style={{ fontSize: 14, color: G.sub, marginTop: 6, lineHeight: 1.5, maxWidth: 400, marginLeft: "auto", marginRight: "auto" }}>
            New cardio, strength and wellness tasks every day for 7–30 days. Your logs check them off, and you finish with a photo collage of your journey.
          </div>
          <button onClick={() => setShowSetup(true)} style={{ marginTop: 18, width: "100%", maxWidth: 420, padding: "16px 0", borderRadius: 16, border: "none", cursor: "pointer",
            background: "linear-gradient(135deg, #EC4899, #1F5F3F)", color: "#fff", fontWeight: 900, fontSize: 16 }}>
            💞 Start a couples challenge
          </button>
          <div style={{ fontSize: 12.5, color: G.sub, marginTop: 10 }}>Invite your partner on Livelee, or send them a link to download the app.</div>
        </div>
      )}

      {showStart && cur && (
        <button onClick={() => setShowSetup(true)} style={{ ...sec, width: "100%", textAlign: "left", cursor: "pointer", display: "flex", alignItems: "center", gap: 12, color: G.text }}>
          <span style={{ width: 44, height: 44, borderRadius: 12, background: G.green, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>💞</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <b style={{ display: "block", fontSize: 15 }}>{cur ? "Start a new couples challenge" : "Start a couples challenge"}</b>
            <span style={{ display: "block", fontSize: 12.5, color: G.sub, marginTop: 2 }}>New cardio, strength and wellness tasks every day. Your logs check them off.</span>
          </span>
          <span style={{ color: G.light, fontSize: 20 }}>›</span>
        </button>
      )}

      {showSetup && <Setup onClose={() => setShowSetup(false)} onSent={() => { setShowSetup(false); load(); }} />}
      {showPicker && cur && <Picker cur={cur} users={users} onClose={() => setShowPicker(false)} onSaved={() => { setShowPicker(false); load(); }} />}
      {showRecap && cur && <Recap cur={cur} users={users} onClose={() => setShowRecap(false)} onViewer={setViewer} />}
      {viewer && <Viewer list={viewer.list} start={viewer.start} users={users} onClose={() => setViewer(null)} />}
    </div>
  );
}

function InviteCard({ c, users, busy, onRespond }: { c: any; users: Record<string, U>; busy: boolean; onRespond: (id: string, a: boolean) => void }) {
  const from = users[c.inviter_id];
  const access = (c.access || []).map((a: string) => CC_ACCESS.find(x => x.id === a)?.label).filter(Boolean);
  return (
    <div style={{ ...sec, borderColor: G.accent, textAlign: "center" }}>
      <div style={{ fontWeight: 900, fontSize: 17 }}>You're invited</div>
      <div style={{ display: "flex", justifyContent: "center", margin: "12px 0" }}><Pair a={from} b={users[c.partner_id]} size={52} ring={G.card} /></div>
      <div style={{ fontSize: 14, color: G.soft }}>{nameOf(from)} wants to do a couples challenge with you.</div>
      <div style={{ background: G.bg, borderRadius: 12, padding: "8px 12px", marginTop: 12, fontSize: 13, textAlign: "left" }}>
        {[["Length", `${c.days} days`], ["Intensity", CC_INTENSITIES.find(x => x.id === c.intensity)?.label || ""], ["Access", access.length ? access.join(", ") : "No equipment"], ["Daily tasks", (c.access || []).includes("gym") ? "Cardio, lifting, bodyweight, wellness" : "Cardio, bodyweight, wellness"]].map(([k, v]) => (
          <div key={k} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "4px 0" }}><span style={{ color: G.sub }}>{k}</span><span style={{ textAlign: "right" }}>{v}</span></div>
        ))}
      </div>
      <div style={{ background: "#1A2A22", borderRadius: 12, padding: 10, marginTop: 10, fontSize: 12.5, color: G.light }}>⏰ Starts at 12:00 AM after you accept</div>
      <button disabled={busy} onClick={() => onRespond(c.id, true)} style={{ ...btn(true, busy), marginTop: 12 }}>Accept invite</button>
      <button disabled={busy} onClick={() => onRespond(c.id, false)} style={{ background: "none", border: "none", color: G.sub, fontSize: 13.5, cursor: "pointer", marginTop: 10 }}>Decline</button>
    </div>
  );
}

function Header({ cur, users }: { cur: any; users: Record<string, U> }) {
  const a = users[cur.inviter_id], b = users[cur.partner_id];
  const streak = (() => {
    const list = (cur.days_list || []) as any[]; let s = 0;
    for (let i = list.length - 1; i >= 0; i--) {
      const full = list[i].done === list[i].tasks.length;
      if (i === list.length - 1 && cur.phase === "live" && !full) continue;
      if (full) s++; else break;
    }
    return s;
  })();
  return (
    <div style={{ background: G.header, borderRadius: 18, padding: 14, marginTop: 4 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <Pair a={a} b={b} size={38} ring={G.header} />
        <div style={{ minWidth: 0 }}><div style={{ fontWeight: 900, fontSize: 17 }}><NameLink username={a?.username} userId={a?.id}>{first(a)}</NameLink> + <NameLink username={b?.username} userId={b?.id}>{first(b)}</NameLink></div>
          <div style={{ fontSize: 12, color: "#D6EBDD" }}>Couples challenge · {CC_INTENSITIES.find(x => x.id === cur.intensity)?.label}</div></div>
      </div>
      <div style={{ display: "flex", gap: 6, marginTop: 10 }}>
        {[[fmtDate(cur.start_date), cur.phase === "upcoming" ? "Starts" : "Started"], [`${cur.days} days`, "Length"], [fmtDate(cur.endDate), "Ends"]].map(([v, l]) => (
          <div key={l} style={{ flex: 1, background: "rgba(0,0,0,.18)", borderRadius: 10, padding: "7px 4px", textAlign: "center" }}>
            <b style={{ display: "block", fontSize: 14 }}>{v}</b><span style={{ fontSize: 10.5, color: "#D6EBDD" }}>{l}</span></div>
        ))}
      </div>
      <div style={{ marginTop: 8, background: "rgba(255,255,255,.14)", borderRadius: 10, padding: 7, textAlign: "center", fontSize: 12.5, fontWeight: 800 }}>
        {cur.phase === "upcoming" ? `⏳ Starts ${fmtLong(cur.start_date)} at 12:00 AM` : cur.phase === "live" ? `🔴 Live · Day ${cur.today} of ${cur.days}${streak ? ` · 🔥 ${streak}-day streak` : ""}` : "🏁 Finished"}
      </div>
    </div>
  );
}

function Daily({ cur, me, users, reload, onViewer, onRecap, onQuit }: { cur: any; me: string; users: Record<string, U>; reload: () => void; onViewer: (v: { list: any[]; start: number }) => void; onRecap: () => void; onQuit: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const [photoDay, setPhotoDay] = useState<number>(cur.today);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const today = (cur.days_list || [])[cur.today - 1];
  const photos: any[] = cur.photos || [];
  const dayPhotos = photos.filter(p => p.day_num === photoDay);
  const photoDays = useMemo(() => Array.from(new Set([cur.today, ...photos.map(p => p.day_num)])).sort((a, b) => b - a), [photos, cur.today]);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []); e.target.value = "";
    if (!files.length) return;
    setUploading(true);
    try {
      for (const f of files.slice(0, 6)) {
        const small = await compressImage(f, 1600, 0.85);
        const path = `couples/${cur.id}/${me}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.jpg`;
        const { error } = await supabase.storage.from("activity").upload(path, small, { contentType: "image/jpeg", upsert: true });
        if (error) throw error;
        const { data } = supabase.storage.from("activity").getPublicUrl(path);
        const r = await api("cc_photo_add", { id: cur.id, url: data.publicUrl });
        if (r.error) throw new Error(r.error);
      }
      setPhotoDay(cur.today);
      await reload();
    } catch (err: any) { alert("Couldn't add that photo. " + (err?.message || "")); }
    setUploading(false);
  }

  return (
    <div>
      <Header cur={cur} users={users} />
      {today && (
        <div style={{ ...sec, borderColor: "rgba(74,157,110,.55)" }}>
          <div style={secH}>Today<span style={{ marginLeft: "auto", color: G.light, letterSpacing: 0, textTransform: "none", fontSize: 12 }}>{today.done} of {today.tasks.length} done</span></div>
          {today.tasks.map((t: any) => <TaskRow key={t.id} t={t} users={users} me={me} open={open === t.id} onToggle={() => setOpen(o => o === t.id ? null : t.id)}
            onCheck={async () => { const r = await api("cc_check", { id: cur.id, task: t.id }); if (r.error) alert(r.error); reload(); }} />)}
          <div style={{ fontSize: 11.5, color: G.sub, marginTop: 2 }}>Counted automatically from what you log. Tap a task to see who did what.</div>
        </div>
      )}

      <div style={{ ...sec, borderColor: G.accent, background: "#14241B" }}>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
          <span style={{ width: 40, height: 40, borderRadius: 12, background: G.green, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>📸</span>
          <div><div style={{ fontWeight: 800, fontSize: 14.5 }}>Snap today for your collage</div>
            <div style={{ fontSize: 12.5, color: "#B8CCBF", marginTop: 2 }}>At the end you'll pick your favorites and get a collage to share. More photos, more to choose from.</div></div>
        </div>
        <div style={{ display: "flex", gap: 6, margin: "10px 0 8px", overflowX: "auto" }}>
          {photoDays.map(d => (
            <button key={d} onClick={() => setPhotoDay(d)} style={{ fontSize: 12, padding: "5px 11px", borderRadius: 99, whiteSpace: "nowrap", cursor: "pointer",
              border: `1.5px solid ${photoDay === d ? G.accent : G.border}`, background: photoDay === d ? G.green : "transparent", color: photoDay === d ? "#fff" : G.soft }}>
              {d === cur.today ? "Today" : `Day ${d}`}</button>
          ))}
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0,1fr))", gap: 4 }}>
          {dayPhotos.map((p, i) => (
            <button key={p.id} onClick={() => onViewer({ list: dayPhotos, start: i })} style={{ padding: 0, border: "none", borderRadius: 8, overflow: "hidden", aspectRatio: "1", cursor: "pointer", background: G.card }}>
              <img src={p.url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} /></button>
          ))}
          {photoDay === cur.today && (
            <button onClick={() => fileRef.current?.click()} disabled={uploading} style={{ aspectRatio: "1", borderRadius: 8, border: `1.5px dashed ${G.accent}`, background: "transparent", color: G.light, fontSize: 24, cursor: "pointer" }}>{uploading ? "…" : "+"}</button>
          )}
        </div>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: G.sub, marginTop: 8 }}>
          <span>{photos.filter(p => p.day_num === cur.today).length} today · {photos.length} so far</span>
          <button onClick={onRecap} style={{ background: "none", border: "none", color: G.light, fontSize: 12, cursor: "pointer", padding: 0 }}>Day by day ›</button>
        </div>
        <input ref={fileRef} type="file" accept="image/*" multiple onChange={onFile} style={{ display: "none" }} />
        <button onClick={() => fileRef.current?.click()} disabled={uploading} style={{ ...btn(true, uploading), marginTop: 10 }}>{uploading ? "Uploading…" : "📷 Add photo"}</button>
      </div>
      <button onClick={onQuit} style={{ background: "none", border: "none", color: "#FCA5A5", fontSize: 12, cursor: "pointer", display: "block", margin: "12px auto 0" }}>Quit challenge</button>
    </div>
  );
}

function Finale({ cur, me, users, onPick, onRecap, onDone }: { cur: any; me: string; users: Record<string, U>; onPick: () => void; onRecap: () => void; onDone: () => void }) {
  const photos: any[] = cur.photos || [];
  const ids: string[] = Array.isArray(cur.collage_photo_ids) && cur.collage_photo_ids.length ? cur.collage_photo_ids : autoPick(photos);
  const urls = ids.map(id => photos.find(p => p.id === id)?.url).filter(Boolean) as string[];
  const [img, setImg] = useState<{ url: string; blob: Blob } | null>(null);
  const [making, setMaking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const key = urls.join("|");
  useEffect(() => {
    let alive = true;
    if (!urls.length) { setImg(null); return; }
    setMaking(true);
    buildCollage(urls).then(b => { if (alive && b) setImg(prev => { if (prev) URL.revokeObjectURL(prev.url); return { url: URL.createObjectURL(b), blob: b }; }); }).finally(() => alive && setMaking(false));
    return () => { alive = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const a = users[cur.inviter_id], b = users[cur.partner_id];
  const fileName = `livelee-couples-${cur.end_date || cur.endDate}.png`;

  async function save() {
    if (!img) return; setNote(null);
    if (isNative()) { if ((await shareBlob(img.blob, fileName, "Our Livelee collage")) === "done") return; }
    if (isMobile()) { window.open(img.url, "_blank"); setNote("Press and hold the image, then tap Save to Photos."); return; }
    const el = document.createElement("a"); el.href = img.url; el.download = fileName; document.body.appendChild(el); el.click(); el.remove();
  }
  async function shareIt() { if (!img) return; if ((await shareBlob(img.blob, fileName, "Our Livelee collage")) === "fallback") save(); }
  async function post() {
    if (!img || posting) return; setPosting(true); setNote(null);
    try {
      const path = `couples/${cur.id}/collage-${me}-${Date.now()}.png`;
      const { error } = await supabase.storage.from("activity").upload(path, img.blob, { contentType: "image/png", upsert: true });
      if (error) throw error;
      const { data } = supabase.storage.from("activity").getPublicUrl(path);
      const other = me === cur.inviter_id ? b : a;
      const row: any = { user_id: me, caption: `${cur.days} days together with @${other?.username || "my partner"} 💞`, media_url: data.publicUrl, media_type: "image", media_types: ["image"], post_type: "general", is_public: true };
      let { error: e2 } = await (supabase as any).from("posts").insert(row);
      if (e2 && /media_types/i.test(e2.message || "")) { delete row.media_types; ({ error: e2 } = await (supabase as any).from("posts").insert(row)); }
      if (e2) throw e2;
      setNote("Posted to your feed.");
    } catch (e: any) { setNote("Couldn't post it. " + (e?.message || "")); }
    setPosting(false);
  }

  return (
    <div>
      <div style={{ ...sec, borderColor: G.accent }}>
        <div style={{ fontWeight: 900, fontSize: 19 }}>You did it</div>
        <div style={{ fontSize: 13, color: G.sub }}>{cur.days} days together, {first(a)} + {first(b)}.{urls.length ? " Here's your collage." : ""}</div>
        {urls.length ? (
          <div style={{ marginTop: 12, borderRadius: 14, overflow: "hidden", border: `1.5px solid ${G.accent}`, background: "#0B110E", minHeight: 120, display: "flex", alignItems: "center", justifyContent: "center" }}>
            {img ? <img src={img.url} alt="Your collage" style={{ width: "100%", display: "block" }} /> : <span style={{ color: G.sub, fontSize: 13, padding: 40 }}>{making ? "Making your collage…" : "Couldn't make the collage."}</span>}
          </div>
        ) : (
          <div style={{ marginTop: 12, padding: 18, borderRadius: 12, background: G.bg, color: G.sub, fontSize: 13, textAlign: "center" }}>No photos were added during this challenge, so there's no collage this time.</div>
        )}
        {urls.length > 0 && <>
          <button onClick={save} disabled={!img} style={{ ...btn(true, !img), marginTop: 12 }}>⬇️ Save collage</button>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 6 }}>
            <button onClick={shareIt} disabled={!img} style={btn(false, !img)}>Share</button>
            <button onClick={post} disabled={!img || posting} style={btn(false, !img || posting)}>{posting ? "Posting…" : "Post to feed"}</button>
          </div>
        </>}
        <div style={{ display: "grid", gridTemplateColumns: photos.length ? "1fr 1fr" : "1fr", gap: 6, marginTop: 6 }}>
          {photos.length > 0 && <button onClick={onPick} style={btn(false)}>Change photos</button>}
          <button onClick={onRecap} style={btn(false)}>Day by day</button>
        </div>
        {note && <div style={{ fontSize: 12.5, color: G.light, textAlign: "center", marginTop: 8 }}>{note}</div>}
      </div>
      <button onClick={onDone} style={{ background: "none", border: "none", color: G.sub, fontSize: 12, cursor: "pointer", display: "block", margin: "10px auto 0" }}>Hide this challenge</button>
    </div>
  );
}

function Picker({ cur, users, onClose, onSaved }: { cur: any; users: Record<string, U>; onClose: () => void; onSaved: () => void }) {
  const photos: any[] = cur.photos || [];
  const [sel, setSel] = useState<string[]>(Array.isArray(cur.collage_photo_ids) && cur.collage_photo_ids.length ? cur.collage_photo_ids : autoPick(photos));
  const [who, setWho] = useState<string>("all");
  const [saving, setSaving] = useState(false);
  const shown = photos.filter(p => who === "all" || p.user_id === who);
  const days = Array.from(new Set(shown.map(p => p.day_num))).sort((a, b) => a - b);
  const grid = collageGrid(sel.length);
  const toggle = (id: string) => setSel(s => s.includes(id) ? s.filter(x => x !== id) : s.length >= 16 ? s : [...s, id]);
  async function make() {
    setSaving(true); const r = await api("cc_collage", { id: cur.id, photoIds: sel.slice(0, grid.count) }); setSaving(false);
    if (r.error) { alert(r.error); return; } onSaved();
  }
  const chip = (on: boolean): React.CSSProperties => ({ fontSize: 12, padding: "5px 11px", borderRadius: 99, cursor: "pointer", border: `1.5px solid ${on ? G.accent : G.border}`, background: on ? G.green : "transparent", color: on ? "#fff" : G.soft });
  return (
    <Sheet title="Collage photos" onClose={onClose} footer={<>
      <div style={{ display: "flex", alignItems: "center", fontSize: 13, marginBottom: 8 }}>
        <span>{sel.length} selected</span>
        <span style={{ marginLeft: "auto", fontSize: 12, color: G.sub }}>{grid.count ? `${grid.count < sel.length ? `Uses the first ${grid.count} · ` : ""}${grid.cols} × ${grid.rows} collage` : "Pick at least 1"}</span>
      </div>
      <button onClick={make} disabled={!grid.count || saving} style={btn(true, !grid.count || saving)}>{saving ? "Saving…" : "Make collage"}</button>
    </>}>
      <div style={{ display: "flex", alignItems: "center" }}>
        <div style={{ fontWeight: 900, fontSize: 18 }}>Pick your collage photos</div>
        <button onClick={() => setSel(autoPick(photos))} style={{ marginLeft: "auto", background: "none", border: "none", color: G.light, fontWeight: 800, fontSize: 13, cursor: "pointer" }}>Auto-pick</button>
      </div>
      <div style={{ fontSize: 12.5, color: G.sub }}>Choose up to 16. Tap again to remove.</div>
      <div style={{ display: "flex", gap: 6, margin: "10px 0 2px" }}>
        <span style={chip(who === "all")} onClick={() => setWho("all")}>All {photos.length}</span>
        {[cur.inviter_id, cur.partner_id].map(id => <span key={id} style={chip(who === id)} onClick={() => setWho(id)}>{first(users[id])}</span>)}
      </div>
      {days.map(d => (
        <div key={d}>
          <div style={{ fontSize: 12, color: G.sub, margin: "12px 0 6px" }}>Day {d}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0,1fr))", gap: 4 }}>
            {shown.filter(p => p.day_num === d).map(p => {
              const n = sel.indexOf(p.id);
              return (
                <button key={p.id} onClick={() => toggle(p.id)} style={{ position: "relative", padding: 0, border: "none", aspectRatio: "1", borderRadius: 8, overflow: "hidden", cursor: "pointer", outline: n >= 0 ? `3px solid ${G.accent}` : "none", outlineOffset: -3 }}>
                  <img src={p.url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  <span style={{ position: "absolute", top: 5, right: 5, width: 22, height: 22, borderRadius: "50%", border: "2px solid #fff", background: n >= 0 ? G.accent : "rgba(0,0,0,.25)", color: "#fff", fontSize: 11, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center", borderColor: n >= 0 ? G.accent : "#fff" }}>{n >= 0 ? n + 1 : ""}</span>
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </Sheet>
  );
}

function Recap({ cur, users, onClose, onViewer }: { cur: any; users: Record<string, U>; onClose: () => void; onViewer: (v: { list: any[]; start: number }) => void }) {
  const [openDay, setOpenDay] = useState<number | null>(null);
  const [openTask, setOpenTask] = useState<string | null>(null);
  const photos: any[] = cur.photos || [];
  const all = [...photos].sort((a, b) => a.day_num - b.day_num || +new Date(a.created_at) - +new Date(b.created_at));
  const days = (cur.days_list || []) as any[];
  const a = users[cur.inviter_id], b = users[cur.partner_id];
  const sprocket: React.CSSProperties = { position: "absolute", top: 0, bottom: 0, width: 6, background: "repeating-linear-gradient(#050706 0 6px,#2a2a2a 6px 11px)" };
  return (
    <Sheet onClose={onClose} bg="#101512">
      <div style={{ textAlign: "center", paddingBottom: 10 }}>
        <div style={{ fontSize: 10.5, letterSpacing: ".18em", color: G.light }}>{cur.days} DAYS TOGETHER</div>
        <div style={{ display: "flex", justifyContent: "center", marginTop: 8 }}><Pair a={a} b={b} size={44} ring="#101512" /></div>
        <div style={{ fontSize: 19, fontWeight: 900, marginTop: 4 }}><NameLink username={a?.username} userId={a?.id}>{first(a)}</NameLink> + <NameLink username={b?.username} userId={b?.id}>{first(b)}</NameLink></div>
        <div style={{ fontSize: 12, color: G.sub }}>Tap a day for stats · tap a photo for full screen</div>
      </div>
      <div style={{ background: "#050706", borderRadius: 6, padding: "6px 18px", position: "relative" }}>
        <div style={{ ...sprocket, left: 3 }} /><div style={{ ...sprocket, right: 3 }} />
        {days.map((d, di) => {
          const dp = all.filter(p => p.day_num === d.n);
          const isOpen = openDay === d.n;
          const isToday = cur.phase === "live" && d.n === cur.today;
          return (
            <div key={d.n} style={{ borderTop: di ? "1px solid #1a1a1a" : "none" }}>
              <div onClick={() => setOpenDay(isOpen ? null : d.n)} role="button" style={{ display: "flex", alignItems: "center", gap: 8, padding: "11px 2px 9px", cursor: "pointer" }}>
                <b style={{ fontSize: 15 }}>Day {d.n}</b>
                <span style={{ fontSize: 11.5, color: G.sub }}>{fmtLong(d.date)}</span>
                <span style={{ marginLeft: "auto", fontSize: 12, color: d.done === d.tasks.length ? G.light : isToday ? G.sub : G.gold }}>{d.done === d.tasks.length ? "✓ " : ""}{d.done}/{d.tasks.length}</span>
                <span style={{ color: G.sub, fontSize: 12 }}>{isOpen ? "▴" : "▾"}</span>
              </div>
              {isOpen && (
                <div style={{ background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 12, padding: "2px 10px", marginBottom: 8 }}>
                  {d.tasks.map((t: any) => {
                    const k = `${d.n}:${t.id}`;
                    return <TaskRow key={k} t={t} users={users} past={!isToday} open={openTask === k} onToggle={() => setOpenTask(o => o === k ? null : k)} />;
                  })}
                </div>
              )}
              {dp.map(p => (
                <button key={p.id} onClick={() => onViewer({ list: all, start: all.indexOf(p) })} style={{ display: "block", width: "100%", padding: 0, border: "none", borderRadius: 4, overflow: "hidden", marginBottom: 6, position: "relative", cursor: "pointer", aspectRatio: "4 / 3", background: G.card }}>
                  <img src={p.url} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  <span style={{ position: "absolute", left: 6, bottom: 6, fontSize: 11, color: "#fff", background: "rgba(0,0,0,.5)", padding: "2px 8px", borderRadius: 99 }}>{first(users[p.user_id])} · {fmtTime(p.created_at)}</span>
                </button>
              ))}
              {!dp.length && <div style={{ fontSize: 11.5, color: "#4B5563", padding: "0 2px 10px" }}>No photos this day</div>}
            </div>
          );
        })}
      </div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "16px 0 4px" }}>
        <img src="/logo-icon.svg" alt="" style={{ width: 24, height: 24, borderRadius: 6, flexShrink: 0 }} />
        <span style={{ display: "inline-flex", alignItems: "baseline", gap: 7, lineHeight: 1 }}>
          <b style={{ fontSize: 15 }}>Livelee</b><span style={{ fontSize: 12.5, color: G.sub }}>Live well, together.</span></span>
      </div>
    </Sheet>
  );
}

function Setup({ onClose, onSent }: { onClose: () => void; onSent: () => void }) {
  const [access, setAccess] = useState<AccessId[]>([]);
  const [intensity, setIntensity] = useState<Intensity>("moderate");
  const [days, setDays] = useState(14);
  const [people, setPeople] = useState<U[] | null>(null);
  const [q, setQ] = useState("");
  const [partner, setPartner] = useState<U | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<U[] | null>(null);
  const [linkNote, setLinkNote] = useState("");
  useEffect(() => { api("cc_following").then(r => setPeople(r.users || [])); }, []);
  // Typing searches everyone on Livelee (not just people you follow).
  useEffect(() => {
    const term = q.trim().replace(/[%,()*\\]/g, "");
    if (term.length < 2) { setFound(null); return; }
    let live = true;
    const t = setTimeout(async () => {
      const { data: { user } } = await supabase.auth.getUser();
      const { data } = await (supabase.from("users") as any).select("id, username, full_name, avatar_url")
        .or(`username.ilike.%${term}%,full_name.ilike.%${term}%`).limit(12);
      if (live) setFound(((data || []) as U[]).filter(u => u.id !== user?.id));
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const list = (found ?? (people || [])).filter(u => found || !q.trim() || `${u.full_name || ""} ${u.username}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8);
  async function shareLink() {
    const url = "https://liveleeapp.com/open?invite=couples";
    const text = `Let's do a couples challenge on Livelee 💞 Download the app and find me there: ${url}`;
    try {
      if (navigator.share) { await navigator.share({ title: "Couples challenge on Livelee", text, url }); setLinkNote("Shared! Once they join, search their name above to send the challenge."); return; }
    } catch { return; }
    try { await navigator.clipboard.writeText(text); setLinkNote("Link copied. Send it to your partner, then search their name above once they join."); }
    catch { setLinkNote(url); }
  }
  const lbl: React.CSSProperties = { fontSize: 11.5, fontWeight: 800, color: G.sub, letterSpacing: ".05em", textTransform: "uppercase", margin: "16px 0 7px" };
  const seg = (on: boolean): React.CSSProperties => ({ textAlign: "center", padding: "10px 2px", borderRadius: 12, border: `1.5px solid ${on ? G.accent : G.border}`, background: on ? "#1A3326" : G.card, color: G.text, fontSize: 13.5, fontWeight: 700, cursor: "pointer" });
  const box = (on: boolean) => <span style={{ marginLeft: "auto", width: 20, height: 20, borderRadius: 6, border: `2px solid ${on ? G.accent : "#3A4A40"}`, background: on ? G.accent : "transparent", color: "#fff", fontSize: 12, fontWeight: 900, display: "flex", alignItems: "center", justifyContent: "center" }}>{on ? "✓" : ""}</span>;
  async function send() {
    if (!partner) return;
    setSaving(true); setErr(null);
    const r = await api("cc_invite", { partnerId: partner.id, access, intensity, days });
    setSaving(false);
    if (r.error) { setErr(r.setup_needed ? "Couples challenges aren't set up yet. Check back soon." : r.error); return; }
    onSent();
  }
  return (
    <Sheet title="Couples challenge" onClose={onClose} footer={<>
      {err && <div style={{ color: "#FCA5A5", fontSize: 13, textAlign: "center", marginBottom: 8 }}>{err}</div>}
      <button onClick={send} disabled={!partner || saving} style={btn(true, !partner || saving)}>{saving ? "Sending…" : partner ? `Send invite to ${first(partner)}` : "Pick your partner"}</button>
    </>}>
      <div style={{ fontSize: 19, fontWeight: 900 }}>Start a couples challenge</div>
      <div style={{ fontSize: 13, color: G.sub }}>New tasks every morning, picked for what you have.</div>
      <div style={lbl}>What do you have access to?</div>
      {CC_ACCESS.map(a => {
        const on = access.includes(a.id);
        return (
          <div key={a.id} onClick={() => setAccess(s => on ? s.filter(x => x !== a.id) : [...s, a.id])} role="button"
            style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 12, border: `1.5px solid ${on ? G.accent : G.border}`, background: on ? "#1A3326" : G.card, marginBottom: 6, cursor: "pointer", fontSize: 14 }}>
            <span style={{ fontSize: 18 }}>{a.icon}</span>{a.label}{box(on)}
          </div>
        );
      })}
      <div style={lbl}>Intensity</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 6 }}>
        {CC_INTENSITIES.map(i => <div key={i.id} style={seg(intensity === i.id)} onClick={() => setIntensity(i.id)}>{i.label}</div>)}
      </div>
      <div style={lbl}>Length</div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 6 }}>
        {CC_LENGTHS.map(n => <div key={n} style={seg(days === n)} onClick={() => setDays(n)}>{n} days</div>)}
      </div>
      <div style={lbl}>Invite your partner</div>
      {partner ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 12, border: `1.5px solid ${G.accent}`, background: "#1A3326" }}>
          <Avatar u={partner} size={30} /><div style={{ minWidth: 0 }}><div style={{ fontWeight: 700 }}>{nameOf(partner)}</div><div style={{ fontSize: 12, color: G.sub }}>@{partner.username}</div></div>
          <button onClick={() => setPartner(null)} style={{ marginLeft: "auto", background: "none", border: "none", color: G.light, fontSize: 13, fontWeight: 800, cursor: "pointer" }}>Change</button>
        </div>
      ) : (
        <>
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search anyone on Livelee"
            style={{ width: "100%", boxSizing: "border-box", background: G.card, border: `1.5px solid ${G.border}`, borderRadius: 12, padding: "11px 12px", color: G.text, fontSize: 14, outline: "none" }} />
          <div style={{ marginTop: 6 }}>
            {people === null ? <div style={{ fontSize: 13, color: G.sub, padding: 8 }}>Loading…</div>
              : list.length === 0 ? <div style={{ fontSize: 13, color: G.sub, padding: 8 }}>{q.trim() ? "No one matches that. Not on Livelee yet? Send them a link below." : "Search your partner's name or @username."}</div>
              : list.map(u => (
                <div key={u.id} onClick={() => setPartner(u)} role="button" style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 4px", borderBottom: `1px solid ${G.line}`, cursor: "pointer" }}>
                  <Avatar u={u} size={30} /><div style={{ minWidth: 0 }}><div style={{ fontSize: 14 }}>{nameOf(u)}</div><div style={{ fontSize: 12, color: G.sub }}>@{u.username}</div></div>
                </div>
              ))}
          </div>
        </>
      )}
      <div style={{ fontSize: 12, color: G.sub, marginTop: 12 }}>They'll get a notification. The challenge starts at 12:00 AM after they accept.</div>
      {!partner && (
        <div style={{ marginTop: 16, padding: 14, borderRadius: 14, border: `1.5px dashed ${G.border}`, background: G.card }}>
          <div style={{ fontWeight: 800, fontSize: 14 }}>Partner not on Livelee yet?</div>
          <div style={{ fontSize: 12.5, color: G.sub, marginTop: 3, lineHeight: 1.45 }}>Send them a link to download the app. Once they sign up, search their name here to send the challenge.</div>
          <button onClick={shareLink} style={{ ...btn(false), marginTop: 10 }}>🔗 Send a download link</button>
          {linkNote && <div style={{ fontSize: 12.5, color: G.light, marginTop: 8, overflowWrap: "anywhere" }}>{linkNote}</div>}
        </div>
      )}
    </Sheet>
  );
}
