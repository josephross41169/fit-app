"use client";
// Profile song (FIT-89) — a MySpace-style song on your profile.
//   <ProfileSongCard>  the card on the profile (30-sec preview + open links)
//   <SongPickerSheet>  search sheet opened by "🎵 Add song" / "Change"

import { useEffect, useRef, useState } from "react";
import { searchSongs, trendingSongs, spotifySearchUrl, type ProfileSong } from "@/lib/music";

// One preview plays at a time, app-wide.
let current: HTMLAudioElement | null = null;
let currentKey = "";
const listeners = new Set<() => void>();
function notify() { listeners.forEach(f => f()); }
function togglePreview(key: string, url: string) {
  if (current && currentKey === key && !current.paused) { current.pause(); notify(); return; }
  if (current) current.pause();
  current = new Audio(url);
  currentKey = key;
  current.onended = notify;
  current.onpause = notify;
  current.play().catch(() => {}).finally(notify);
  notify();
}
/** Start a preview unless it's already playing. Browsers can block sound
 *  that starts without a tap — then it just stays paused (no error shown). */
function startPreview(key: string, url: string) {
  if (current && currentKey === key && !current.paused) return;
  if (current) current.pause();
  current = new Audio(url);
  currentKey = key;
  current.onended = notify;
  current.onpause = notify;
  current.play().catch(() => {}).finally(notify);
  notify();
}
export function stopPreview() { if (current) { current.pause(); notify(); } }
function usePlaying(key: string) {
  const [, force] = useState(0);
  useEffect(() => { const f = () => force(n => n + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return !!current && currentKey === key && !current.paused;
}

function PlayButton({ k, url, size = 40 }: { k: string; url?: string | null; size?: number }) {
  const playing = usePlaying(k);
  if (!url) return null;
  return (
    <button type="button" aria-label={playing ? "Pause preview" : "Play preview"}
      onClick={(e) => { e.stopPropagation(); togglePreview(k, url); }}
      style={{ width: size, height: size, borderRadius: "50%", border: "none", flexShrink: 0, cursor: "pointer",
        background: "#4A9D6E", color: "#0E1A13", display: "flex", alignItems: "center", justifyContent: "center" }}>
      {playing
        ? <svg width={size * 0.4} height={size * 0.4} viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>
        : <svg width={size * 0.4} height={size * 0.4} viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>}
    </button>
  );
}

const linkBtn: React.CSSProperties = {
  fontSize: 12, fontWeight: 800, padding: "6px 11px", borderRadius: 99, textDecoration: "none",
  border: "1px solid #2E3D33", background: "#141B17", color: "#E8EDE9", whiteSpace: "nowrap",
};

export function ProfileSongCard({ song, isOwn, onChange, onRemove, autoPlay }: {
  song: ProfileSong; isOwn: boolean; onChange?: () => void; onRemove?: () => void;
  /** Play the preview as soon as the profile opens (other people's profiles). */
  autoPlay?: boolean;
}) {
  useEffect(() => () => stopPreview(), []);
  useEffect(() => {
    if (!autoPlay || !song.preview) return;
    const t = setTimeout(() => startPreview(`profile-${song.id}`, song.preview!), 400);
    return () => clearTimeout(t);
  }, [autoPlay, song.id, song.preview]);
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, background: "#161D19", border: "1px solid #2A3A2A",
      borderRadius: 14, padding: 10, marginBottom: 14 }}>
      {song.art
        ? <img src={song.art} alt="" style={{ width: 56, height: 56, borderRadius: 10, objectFit: "cover", flexShrink: 0 }} />
        : <div style={{ width: 56, height: 56, borderRadius: 10, background: "#22302A", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 24, flexShrink: 0 }}>🎵</div>}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 10, fontWeight: 800, color: "#4A9D6E", letterSpacing: 0.8, textTransform: "uppercase" }}>🎵 Profile song</div>
        <div style={{ fontSize: 15, fontWeight: 800, color: "#F0F0F0", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{song.title}</div>
        <div style={{ fontSize: 12, color: "#9DB0A6", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{song.artist}</div>
        <div style={{ display: "flex", gap: 6, marginTop: 7, flexWrap: "wrap" }}>
          <a href={spotifySearchUrl(song)} target="_blank" rel="noopener noreferrer" style={{ ...linkBtn, color: "#1ED760" }}>Spotify ↗</a>
          {song.appleUrl && <a href={song.appleUrl} target="_blank" rel="noopener noreferrer" style={{ ...linkBtn, color: "#FC5C7D" }}>Apple Music ↗</a>}
          {isOwn && <button type="button" onClick={onChange} style={{ ...linkBtn, cursor: "pointer", fontFamily: "inherit" }}>Change</button>}
          {isOwn && <button type="button" onClick={onRemove} style={{ ...linkBtn, cursor: "pointer", fontFamily: "inherit", color: "#9DB0A6" }}>Remove</button>}
        </div>
      </div>
      <PlayButton k={`profile-${song.id}`} url={song.preview} size={44} />
    </div>
  );
}

export function AddSongButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}
      style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: "11px 0",
        marginBottom: 14, borderRadius: 14, border: "1.5px dashed #2E3D33", background: "#141B17", color: "#4A9D6E",
        fontWeight: 800, fontSize: 14, cursor: "pointer", fontFamily: "inherit" }}>
      🎵 Add a song to your profile
    </button>
  );
}

export function SongPickerSheet({ open, onClose, onPick }: {
  open: boolean; onClose: () => void; onPick: (s: ProfileSong) => Promise<void> | void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ProfileSong[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const seq = useRef(0);
  const [trending, setTrending] = useState<ProfileSong[]>([]);
  useEffect(() => {
    if (!open || trending.length) return;
    let live = true;
    trendingSongs().then(t => { if (live) setTrending(t.slice(0, 5)); });
    return () => { live = false; };
  }, [open, trending.length]);

  useEffect(() => { if (!open) { stopPreview(); setQ(""); setResults([]); setErr(""); } }, [open]);
  useEffect(() => {
    if (!open) return;
    const term = q.trim();
    if (term.length < 2) { setResults([]); setErr(""); return; }
    const my = ++seq.current;
    const t = setTimeout(async () => {
      setBusy(true); setErr("");
      try {
        const r = await searchSongs(term);
        if (my === seq.current) { setResults(r); if (!r.length) setErr("No songs found. Try the artist's name too."); }
      } catch { if (my === seq.current) setErr("Search isn't working right now. Try again in a moment."); }
      finally { if (my === seq.current) setBusy(false); }
    }, 350);
    return () => clearTimeout(t);
  }, [q, open]);

  if (!open) return null;
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, zIndex: 1000, background: "rgba(0,0,0,0.6)",
      display: "flex", alignItems: "flex-end", justifyContent: "center" }} className="song-sheet-wrap">
      <style>{`@media (min-width: 768px){ .song-sheet-wrap{ align-items:center !important; } .song-sheet{ border-radius:20px !important; max-height:80vh !important; } }`}</style>
      <div className="song-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-label="Add a song"
        style={{ width: "100%", maxWidth: 520, maxHeight: "88vh", display: "flex", flexDirection: "column", background: "#121915",
          border: "1px solid #243329", borderRadius: "20px 20px 0 0", overflow: "hidden",
          paddingBottom: "env(safe-area-inset-bottom)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 18px 10px" }}>
          <div style={{ fontWeight: 900, fontSize: 18, color: "#F0F0F0" }}>🎵 Add a song</div>
          <button type="button" onClick={onClose} aria-label="Close" style={{ width: 32, height: 32, borderRadius: "50%", border: "none", background: "#1E2A23", color: "#E8EDE9", fontSize: 18, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ padding: "0 18px 12px" }}>
          <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder="Search a song or artist"
            style={{ width: "100%", boxSizing: "border-box", padding: "12px 14px", borderRadius: 12, border: "1.5px solid #2E3D33",
              background: "#0E1311", color: "#F0F0F0", fontSize: 16, outline: "none", fontFamily: "inherit" }} />
        </div>
        <div style={{ overflowY: "auto", padding: "0 10px 14px", flex: 1 }}>
          {busy && results.length === 0 && <div style={{ padding: 20, textAlign: "center", color: "#9DB0A6", fontSize: 13 }}>Searching…</div>}
          {err && !busy && <div style={{ padding: 20, textAlign: "center", color: "#9DB0A6", fontSize: 13 }}>{err}</div>}
          {!q.trim() && trending.length > 0 && <div style={{ padding: "4px 8px 2px", fontSize: 11, fontWeight: 800, color: "#4A9D6E", letterSpacing: 0.8, textTransform: "uppercase" }}>🔥 Trending now</div>}
          {!q.trim() && trending.length === 0 && <div style={{ padding: 20, textAlign: "center", color: "#6C7F72", fontSize: 13 }}>Pick the song that gets you going. Visitors can play a 30-second preview.</div>}
          {(q.trim() ? results : trending).map(s => (
            <div key={s.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: 8, borderRadius: 12 }}>
              <img src={s.art} alt="" style={{ width: 48, height: 48, borderRadius: 8, objectFit: "cover", flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 800, color: "#F0F0F0", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.title}</div>
                <div style={{ fontSize: 12, color: "#9DB0A6", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.artist}{s.album ? ` · ${s.album}` : ""}</div>
              </div>
              <PlayButton k={`pick-${s.id}`} url={s.preview} size={34} />
              <button type="button" disabled={!!saving}
                onClick={async () => { setSaving(s.id); try { stopPreview(); await onPick(s); } finally { setSaving(null); } }}
                style={{ padding: "8px 14px", borderRadius: 99, border: "none", background: "#4A9D6E", color: "#0E1A13",
                  fontWeight: 900, fontSize: 13, cursor: saving ? "default" : "pointer", flexShrink: 0, fontFamily: "inherit" }}>
                {saving === s.id ? "…" : "Add"}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
