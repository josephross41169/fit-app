"use client";
// app/(public)/open/page.tsx
// Landing page for shared links (profiles, posts, groups, recaps) when the
// visitor isn't signed in on the website.
//   • iPhone → straight to Livelee on the App Store.
//   • Android → tries the app, otherwise Google Play / App Store buttons.
//   • Computer → App Store / Google Play buttons, plus "Log in on the web".

import { useEffect, useState } from "react";

const APP_STORE = "https://apps.apple.com/app/id6764688063";
// Not on Google Play yet — set this to the Play Store link once it's live
// and the "Get it on Google Play" button comes back.
const PLAY_STORE = "";

export default function OpenInAppPage() {
  const [to, setTo] = useState("/recap");
  const [platform, setPlatform] = useState<"ios" | "android" | "web">("web");
  const [invite, setInvite] = useState(false);

  useEffect(() => {
    let dest = "/recap";
    try {
      const q = new URLSearchParams(window.location.search).get("to") || "/recap";
      if (/^\/[A-Za-z0-9/_-]*$/.test(q)) dest = q;
    } catch {}
    setTo(dest);
    try { setInvite(new URLSearchParams(window.location.search).get("invite") === "couples"); } catch {}
    const ua = navigator.userAgent || "";
    const p = /iPhone|iPad|iPod/i.test(ua) || ((navigator as any).maxTouchPoints > 1 && /Macintosh/.test(ua)) ? "ios" : /Android/i.test(ua) ? "android" : "web";
    setPlatform(p);
    // iPhone: go straight to the App Store (it shows "Open" if Livelee is
    // already installed). Android: try the app first; if it isn't installed
    // nothing happens and the buttons below stay on screen.
    if (p === "ios") window.location.replace(APP_STORE);
    else if (p === "android") window.location.href = `livelee:/${dest}`;
  }, []);

  const btn: React.CSSProperties = { display: "block", width: "100%", padding: 15, borderRadius: 14, fontWeight: 900, fontSize: 16, textAlign: "center", textDecoration: "none", marginTop: 12 };
  return (
    <div style={{ minHeight: "100vh", background: "#0D0D0D", color: "#F0F0F0", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, fontFamily: "inherit" }}>
      <div style={{ width: "100%", maxWidth: 400, textAlign: "center" }}>
        <img src="/logo-icon.svg" alt="" width={64} height={64} style={{ borderRadius: 16 }} />
        <div style={{ fontWeight: 900, fontSize: 26, marginTop: 14 }}>{invite ? "You're invited to a couples challenge 💞" : "See the full recap on Livelee"}</div>
        <div style={{ color: "#9CA3AF", fontSize: 14, fontWeight: 700, marginTop: 8, lineHeight: 1.5 }}>
          {invite ? "Get Livelee, make your account, and your partner can send you the challenge." : "Track workouts, cardio and wellness, and get your own monthly recap."}
        </div>
        {platform === "android" && (
          <a href={`livelee:/${to}`} style={{ ...btn, marginTop: 22, background: "linear-gradient(135deg,#1F5F3F,#4A9D6E)", color: "#fff" }}>Open in the Livelee app</a>
        )}
        {platform !== "android" && (
          <a href={APP_STORE} style={{ ...btn, marginTop: 22, background: "#F0F0F0", color: "#0D0D0D" }}>Download on the App Store</a>
        )}
        {platform !== "ios" && !PLAY_STORE && (
          <div style={{ color: "#9CA3AF", fontSize: 13, fontWeight: 700, marginTop: 14 }}>Coming soon to Google Play.</div>
        )}
        {platform !== "ios" && PLAY_STORE && (
          <a href={PLAY_STORE} style={{ ...btn, background: "#F0F0F0", color: "#0D0D0D" }}>Get it on Google Play</a>
        )}
        <a href="/login" style={{ ...btn, background: "transparent", border: "1.5px solid #2A3A2A", color: "#4A9D6E" }}>Log in on the web</a>
      </div>
    </div>
  );
}
