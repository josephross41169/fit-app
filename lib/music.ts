// Music helpers (FIT-89).
//
// • Profile song — searched through Apple's free public song catalog (the
//   iTunes Search API: no key, no login, works for everyone). We keep the
//   30-second preview, the artwork and links out to Apple Music + Spotify.
// • Workout playlist — the user pastes a Spotify / Apple Music / YouTube
//   link and we show that service's own embedded player.

export interface ProfileSong {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  art: string;              // artwork URL (square)
  preview?: string | null;  // 30-second preview (m4a)
  appleUrl?: string | null; // Apple Music / iTunes page
}

/** Search songs by name or artist. */
export async function searchSongs(q: string, limit = 15): Promise<ProfileSong[]> {
  const term = q.trim();
  if (!term) return [];
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=${limit}`;
  const r = await fetch(url);
  if (!r.ok) throw new Error(`search ${r.status}`);
  const j = await r.json();
  return (j.results || [])
    .filter((x: any) => x.trackName && x.artistName)
    .map((x: any) => ({
      id: String(x.trackId),
      title: x.trackName,
      artist: x.artistName,
      album: x.collectionName || null,
      // The API gives 100px art; the same URL serves bigger sizes.
      art: String(x.artworkUrl100 || "").replace(/\/\d+x\d+bb\./, "/600x600bb."),
      preview: x.previewUrl || null,
      appleUrl: x.trackViewUrl || null,
    }));
}

/** Top songs right now (Apple's most-played chart, via our API). */
export async function trendingSongs(): Promise<ProfileSong[]> {
  try {
    const r = await fetch("/api/music/trending");
    if (!r.ok) return [];
    const j = await r.json();
    return Array.isArray(j.songs) ? j.songs : [];
  } catch { return []; }
}

/** Spotify search page for the song (opens the Spotify app on phones). */
export function spotifySearchUrl(s: { title: string; artist: string }) {
  return `https://open.spotify.com/search/${encodeURIComponent(`${s.title} ${s.artist}`)}`;
}

/** A tidy, validated profile song from whatever is stored in the DB. */
export function asProfileSong(v: any): ProfileSong | null {
  if (!v || typeof v !== "object") return null;
  if (typeof v.title !== "string" || typeof v.artist !== "string") return null;
  const httpsOrNull = (u: any) => (typeof u === "string" && /^https:\/\//.test(u) ? u : null);
  return {
    id: String(v.id ?? ""),
    title: v.title.slice(0, 200),
    artist: v.artist.slice(0, 200),
    album: typeof v.album === "string" ? v.album.slice(0, 200) : null,
    art: httpsOrNull(v.art) || "",
    preview: httpsOrNull(v.preview),
    appleUrl: httpsOrNull(v.appleUrl),
  };
}

export type MusicProvider = "spotify" | "apple" | "youtube";
export interface PlaylistLink {
  provider: MusicProvider;
  kind: string;      // playlist / album / track / artist / video
  embedUrl: string;  // what goes in the <iframe>
  openUrl: string;   // the link itself, cleaned up
}

/** Recognise a Spotify / Apple Music / YouTube (Music) link. Null if it isn't one. */
export function parsePlaylistLink(raw: string): PlaylistLink | null {
  const text = (raw || "").trim();
  // People often paste "Check out this playlist https://…" — pull the URL out.
  const m = text.match(/https?:\/\/[^\s]+/i);
  if (!m) return null;
  let u: URL;
  try { u = new URL(m[0]); } catch { return null; }
  const host = u.hostname.replace(/^www\./, "").toLowerCase();

  if (host === "open.spotify.com") {
    const p = u.pathname.replace(/^\/intl-[a-z-]+/i, "").split("/").filter(Boolean);
    if (p[0] === "embed") p.shift();
    const [kind, id] = p;
    if (!["playlist", "album", "track", "artist", "episode", "show"].includes(kind) || !/^[A-Za-z0-9]+$/.test(id || "")) return null;
    return { provider: "spotify", kind, embedUrl: `https://open.spotify.com/embed/${kind}/${id}`, openUrl: `https://open.spotify.com/${kind}/${id}` };
  }

  if (host === "music.apple.com" || host === "embed.music.apple.com") {
    const kind = /\/playlist\//.test(u.pathname) ? "playlist" : /\/album\//.test(u.pathname) ? "album" : /\/song\//.test(u.pathname) ? "track" : "";
    if (!kind) return null;
    const path = u.pathname + (u.searchParams.get("i") ? `?i=${encodeURIComponent(u.searchParams.get("i")!)}` : "");
    return { provider: "apple", kind, embedUrl: `https://embed.music.apple.com${path}`, openUrl: `https://music.apple.com${path}` };
  }

  if (host === "music.youtube.com" || host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be") {
    const list = u.searchParams.get("list");
    if (list && /^[A-Za-z0-9_-]+$/.test(list)) {
      return { provider: "youtube", kind: "playlist", embedUrl: `https://www.youtube.com/embed/videoseries?list=${list}`, openUrl: `https://${host === "music.youtube.com" ? "music.youtube.com" : "www.youtube.com"}/playlist?list=${list}` };
    }
    const vid = host === "youtu.be" ? u.pathname.slice(1) : u.searchParams.get("v");
    if (vid && /^[A-Za-z0-9_-]{6,20}$/.test(vid)) {
      return { provider: "youtube", kind: "video", embedUrl: `https://www.youtube.com/embed/${vid}`, openUrl: `https://${host === "music.youtube.com" ? "music.youtube.com" : "www.youtube.com"}/watch?v=${vid}` };
    }
    return null;
  }
  return null;
}

export const PROVIDER_LABEL: Record<MusicProvider, string> = {
  spotify: "Spotify", apple: "Apple Music", youtube: "YouTube",
};
