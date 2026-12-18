"use client";
// Workout playlist (FIT-89).
//   <PlaylistEmbed url>   the service's own player on a workout card
//   <PlaylistField>       "🎧 Add playlist" on the workout log screen

import { useState } from "react";
import { parsePlaylistLink, PROVIDER_LABEL } from "@/lib/music";

export function PlaylistEmbed({ url, compact }: { url?: string | null; compact?: boolean }) {
  const link = url ? parsePlaylistLink(url) : null;
  if (!link) return null;
  // Spotify's player comes in 80px (one row) and 152px (with art) heights.
  const h = link.provider === "spotify"
    ? (compact || link.kind === "track" ? 80 : 152)
    : link.provider === "apple" ? (link.kind === "track" ? 175 : 300)
    : 200;
  return (
    <div style={{ borderRadius: 12, overflow: "hidden", background: "#0E1311" }} onClick={e => e.stopPropagation()}>
      <div style={{ fontSize: 10, fontWeight: 800, color: "#9DB0A6", letterSpacing: 0.8, textTransform: "uppercase", padding: "8px 10px 6px" }}>
        🎧 Workout {link.kind === "track" || link.kind === "video" ? "song" : link.kind} · {PROVIDER_LABEL[link.provider]}
      </div>
      <iframe
        src={link.embedUrl}
        title={`${PROVIDER_LABEL[link.provider]} player`}
        width="100%"
        height={h}
        loading="lazy"
        style={{ border: 0, display: "block", borderRadius: 12 }}
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
      />
    </div>
  );
}

export function PlaylistField({ value, onChange, boxStyle }: {
  value: string; onChange: (v: string) => void; boxStyle?: React.CSSProperties;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const link = value ? parsePlaylistLink(value) : null;

  const accept = (raw: string) => {
    const l = parsePlaylistLink(raw);
    if (!l) { setErr("That doesn't look like a Spotify, Apple Music or YouTube link."); return false; }
    onChange(l.openUrl); setDraft(""); setErr(""); setEditing(false); return true;
  };
  const pasteFromClipboard = async () => {
    try {
      const t = await navigator.clipboard.readText();
      if (!accept(t)) setDraft(t);
    } catch { setErr("Couldn't read your clipboard. Paste the link in the box instead."); }
  };

  if (link) {
    return (
      <div className="funnel-wide" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <PlaylistEmbed url={value} compact />
        <button type="button" onClick={() => onChange("")}
          style={{ alignSelf: "flex-end", padding: "6px 12px", borderRadius: 10, border: "1px solid #2E3D33", background: "transparent", color: "#9DB0A6", fontWeight: 800, fontSize: 12, cursor: "pointer" }}>
          Remove playlist
        </button>
      </div>
    );
  }
  if (!editing) {
    return (
      <button type="button" className="funnel-box funnel-wide" onClick={() => setEditing(true)}
        style={{ border: "2px dashed #2E3D33", background: "transparent", cursor: "pointer", ...boxStyle }}>
        <span style={{ fontSize: 24 }}>🎧</span>
        <span style={{ fontWeight: 900, fontSize: 16, color: "#F0F0F0" }}>Add playlist</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: "#9DB0A6" }}>Spotify, Apple Music or YouTube link</span>
      </button>
    );
  }
  return (
    <div className="funnel-wide" style={{ border: "2px solid #2E3D33", borderRadius: 18, padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontWeight: 900, fontSize: 15, color: "#F0F0F0" }}>🎧 Add playlist</div>
      <div style={{ fontSize: 12, color: "#9DB0A6", lineHeight: 1.45 }}>In Spotify, open the playlist → <b>⋯</b> → <b>Share</b> → <b>Copy link</b>. Then paste it here.</div>
      <button type="button" onClick={pasteFromClipboard}
        style={{ padding: "11px 0", borderRadius: 12, border: "none", background: "#1ED760", color: "#06120B", fontWeight: 900, fontSize: 14, cursor: "pointer" }}>
        📋 Paste copied link
      </button>
      <div style={{ display: "flex", gap: 8 }}>
        <input value={draft} onChange={e => { setDraft(e.target.value); setErr(""); }} placeholder="https://open.spotify.com/playlist/…"
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); accept(draft); } }}
          style={{ flex: 1, minWidth: 0, padding: "10px 12px", borderRadius: 10, border: "1.5px solid #2E3D33", background: "#0E1311", color: "#F0F0F0", fontSize: 16, outline: "none", fontFamily: "inherit" }} />
        <button type="button" onClick={() => accept(draft)}
          style={{ padding: "0 14px", borderRadius: 10, border: "none", background: "#4A9D6E", color: "#0E1A13", fontWeight: 900, fontSize: 13, cursor: "pointer" }}>Add</button>
      </div>
      {err && <div style={{ fontSize: 12, color: "#F87171" }}>{err}</div>}
      <button type="button" onClick={() => { setEditing(false); setErr(""); setDraft(""); }}
        style={{ alignSelf: "flex-start", padding: 0, border: "none", background: "none", color: "#9DB0A6", fontSize: 12, fontWeight: 700, cursor: "pointer" }}>Cancel</button>
    </div>
  );
}
