// app/api/music/trending/route.ts
// Top songs right now (FIT-89) for the "Add a song" sheet. Apple's public
// "most played" chart has no CORS headers, so the browser can't read it
// directly — we fetch it here, add 30-second previews via the iTunes lookup,
// and cache the result for a few hours.
import { NextRequest, NextResponse } from "next/server";

export const revalidate = 21600; // 6 hours

export async function GET(req: NextRequest) {
  const country = (req.nextUrl.searchParams.get("country") || "us").toLowerCase().replace(/[^a-z]/g, "").slice(0, 2) || "us";
  try {
    const rss = await fetch(`https://rss.applemarketingtools.com/api/v2/${country}/music/most-played/25/songs.json`, { next: { revalidate } });
    if (!rss.ok) throw new Error(`chart ${rss.status}`);
    const chart = await rss.json();
    const ids: string[] = (chart?.feed?.results || []).map((r: any) => String(r.id)).filter((x: string) => /^\d+$/.test(x));
    if (!ids.length) return NextResponse.json({ songs: [] });
    const lk = await fetch(`https://itunes.apple.com/lookup?id=${ids.join(",")}&country=${country}`, { next: { revalidate } });
    const look = lk.ok ? await lk.json() : { results: [] };
    const byId = new Map<string, any>((look.results || []).map((x: any) => [String(x.trackId), x]));
    const songs = ids.map(id => byId.get(id)).filter(Boolean)
      .filter((x: any) => x.trackName && x.artistName && x.previewUrl)
      .slice(0, 10)
      .map((x: any) => ({
        id: String(x.trackId),
        title: x.trackName,
        artist: x.artistName,
        album: x.collectionName || null,
        art: String(x.artworkUrl100 || "").replace(/\/\d+x\d+bb\./, "/600x600bb."),
        preview: x.previewUrl || null,
        appleUrl: x.trackViewUrl || null,
      }));
    return NextResponse.json({ songs }, { headers: { "Cache-Control": "public, s-maxage=21600, stale-while-revalidate=86400" } });
  } catch (e: any) {
    return NextResponse.json({ songs: [], error: e?.message || "failed" }, { status: 200 });
  }
}
