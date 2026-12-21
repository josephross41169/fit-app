"use client";
import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useAuth } from "@/lib/auth";
import BottomNav from "@/components/BottomNav";
import MessagesFAB from "@/components/MessagesFAB";
import NetworkTimeoutBanner from "@/components/NetworkTimeoutBanner";
import NativePushInit from "@/components/NativePushInit";
import DeepLinkInit from "@/components/DeepLinkInit";
import { WearableAutoSync } from "@/components/WearableConnect";
import PageIntro from "@/components/PageIntro";
import { isBusinessAccount } from "@/lib/businessTypes";

// Routes business accounts should never visit. Centralized here so the
// same list powers both the redirect guard and BottomNav's tab filter.
// Keep in sync with BottomNav.tsx businessHiddenHrefs.
// Pages that already push their own header below the notch / Dynamic Island.
// Every other page gets the top safe-area spacing from this layout.
const SELF_SAFE_TOP = ["/feed", "/post", "/stats", "/discover"];

const BUSINESS_BLOCKED_ROUTES = [
  "/post",
  "/stats",
  "/rivals",
  "/workout-plan",
  "/prs",
  "/track",
  "/tier-preview",
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  // When the phone sleeps or the app goes to the background, drop focus from
  // any text box. Otherwise iOS keeps the field "being typed in" and shows its
  // "Undo Typing" pop-up when the phone is picked back up.
  useEffect(() => {
    const blur = () => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) el.blur();
    };
    const onVis = () => { if (document.visibilityState === "hidden") blur(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", blur);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", blur);
    };
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window !== "undefined") {
      return localStorage.getItem("sidebar_collapsed") === "true";
    }
    return false;
  });

  useEffect(() => {
    if (loading || user) return;
    // Shared links (profiles, posts, groups, recaps — liveleeapp.com/...):
    // visitors who aren't signed in on the website go to the "get the app"
    // page (straight to the App Store on iPhone) instead of the login screen.
    // Not in the app itself.
    const native = typeof window !== "undefined" && !!(window as any).Capacitor?.isNativePlatform?.();
    if (!native && /^\/(recap|profile|post|groups)(\/|$)/.test(pathname || "")) router.replace(`/open?to=${encodeURIComponent(pathname || "/recap")}`);
    else router.push("/login");
  }, [user, loading, router, pathname]);

  // New accounts (Dec 2026 signup flow) finish setup before using the app.
  // Only accounts still on the temporary signup username are sent, so every
  // existing user is unaffected.
  useEffect(() => {
    if (loading || !user?.profile) return;
    const p: any = user.profile;
    if (p.onboarded === true) return;
    if (!/^user_[a-z0-9]{8}$/.test(String(p.username || ""))) return;
    if (pathname?.startsWith("/onboarding")) return;
    router.replace(isBusinessAccount(p) ? "/onboarding/business" : "/onboarding");
  }, [pathname, user, loading, router]);

  // Redirect business users away from athlete-only pages. Runs whenever
  // the route or auth state changes. Sends them to their profile, which is
  // their business's "home base" in this app.
  useEffect(() => {
    if (loading || !user) return;
    if (!isBusinessAccount(user.profile)) return;
    const blocked = BUSINESS_BLOCKED_ROUTES.some(r => pathname?.startsWith(r));
    if (blocked) {
      const handle = user.profile?.username;
      router.replace(handle ? `/profile/${handle}` : "/feed");
    }
  }, [pathname, user, loading, router]);

  useEffect(() => {
    function handleToggle(e: Event) {
      const ce = e as CustomEvent<{ collapsed: boolean }>;
      setSidebarCollapsed(ce.detail.collapsed);
    }
    window.addEventListener("sidebar_toggle", handleToggle);
    return () => window.removeEventListener("sidebar_toggle", handleToggle);
  }, []);

  if (loading) return (
    <div style={{ minHeight: "100vh", background: "#0E1311", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ width: 40, height: 40, borderRadius: "50%", border: "4px solid #1E3D34", borderTopColor: "#1F5F3F", animation: "spin 0.8s linear infinite" }} />
      <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
    </div>
  );

  if (!user) return null;

  const selfSafe = SELF_SAFE_TOP.some(r => pathname === r || pathname?.startsWith(r + "/"));

  return (
    <div style={{ minHeight: "100vh", background: "#0E1311" }}>
      {/* Status-bar shield: keeps scrolled content from sliding under the
          iPhone status bar / Dynamic Island. 0px tall on desktop. */}
      <div aria-hidden style={{ position: "fixed", top: 0, left: 0, right: 0, height: "var(--safe-top)", background: "#0E1311", zIndex: 150, pointerEvents: "none" }} />
      <BottomNav />
      <MessagesFAB />
      <main
        style={{
          paddingBottom: 80,
          paddingTop: selfSafe ? 0 : "var(--safe-top)",
          // On desktop: offset by sidebar width with smooth transition
          transition: "padding-left 0.25s cubic-bezier(0.4,0,0.2,1)",
        }}
        // Mobile: no left padding (bottom nav); md+: offset by sidebar
        className="md:pb-0"
      >
        {/* Inline style for responsive sidebar offset — avoids Tailwind purge issues */}
        <style>{`
          @media (min-width: 768px) {
            main {
              padding-left: ${sidebarCollapsed ? "64px" : "224px"} !important;
            }
          }
        `}</style>
        <NetworkTimeoutBanner />
        <NativePushInit />
        <DeepLinkInit />
        <WearableAutoSync />
        {!isBusinessAccount(user.profile) && <PageIntro createdAt={(user as any).created_at} />}
        {children}
      </main>
    </div>
  );
}
