"use client";
// components/DeepLinkInit.tsx
// Opens the right screen when the App Store / Play Store app is opened from a
// link, e.g. livelee://recap → the monthly recap, livelee://recap/2026-11 →
// November's recap. (The "View my full recap" link on shared month cards
// goes to liveleeapp.com/recap, which hands off to the app with this scheme.)
// Does nothing on the website.
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** livelee://recap/2026-11 or https://liveleeapp.com/recap/2026-11 → "/recap/2026-11" */
export function deepLinkPath(raw: string): string | null {
  try {
    const u = new URL(raw);
    let path = u.protocol === "livelee:" ? `/${u.host}${u.pathname}` : u.pathname;
    path = path.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
    if (!/^\/[A-Za-z0-9/_-]*$/.test(path)) return null;
    return path === "/" ? "/feed" : path;
  } catch { return null; }
}

export default function DeepLinkInit() {
  const router = useRouter();
  useEffect(() => {
    const native = typeof window !== "undefined" && !!(window as any).Capacitor?.isNativePlatform?.();
    if (!native) return;
    let remove: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      try {
        const { App } = await import("@capacitor/app");
        const go = (url?: string | null) => { const p = url ? deepLinkPath(url) : null; if (p) router.push(p); };
        const launch = await App.getLaunchUrl();
        if (!cancelled) go(launch?.url);
        const h = await App.addListener("appUrlOpen", e => go(e.url));
        remove = () => h.remove();
        if (cancelled) remove();
      } catch (e) {
        console.warn("[deep-link] init failed", e);
      }
    })();
    return () => { cancelled = true; remove?.(); };
  }, [router]);
  return null;
}
