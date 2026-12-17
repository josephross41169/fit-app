"use client";

// ─── app/(app)/profile/[username]/page.tsx ─────────────────────────────────
// PUBLIC profile route. This used to be a separate, older copy of the profile
// UI that drifted out of sync with the owner's own /profile page. It now
// renders the EXACT same ProfilePage component the owner sees, in read-only
// mode: ProfilePage takes `overrideUserId` + `overrideProfile`, fetches that
// person's data, and hides every owner-only control (Edit, Add highlights,
// Goals +New, Customizations, Report Achievement, photo editing) — showing a
// Follow button in place of Edit. One page, no more drift.

import { useEffect, useState } from "react";
import { useShellParams } from "@/lib/shellRoutes";
import { supabase } from "@/lib/supabase";
import ProfilePage from "../page";
import { ProfileHeaderSkeleton, SkeletonStyles } from "@/components/Skeleton";
import { looksLikeUserId } from "@/lib/profileLink";

export default function PublicProfilePage() {
  const params = useShellParams();
  const username = (params?.username as string) || "";
  const [profileRow, setProfileRow] = useState<any | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "notfound">("loading");

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!username || username === "_") return; // wait for the real username (app shell)
      setStatus("loading");
      try {
        // Links that only knew someone's user id use /profile/<id>.
        let { data } = await supabase.from("users").select("*").eq("username", username).maybeSingle();
        if (!data && looksLikeUserId(username)) ({ data } = await supabase.from("users").select("*").eq("id", username).maybeSingle());
        if (!alive) return;
        if (!data) { setStatus("notfound"); return; }
        setProfileRow(data);
        setStatus("ready");
      } catch {
        if (alive) setStatus("notfound");
      }
    })();
    return () => { alive = false; };
  }, [username]);

  if (status === "loading") {
    return (
      <>
        <SkeletonStyles />
        <div style={{ maxWidth: 1280, margin: "0 auto", padding: "0 16px" }}>
          <ProfileHeaderSkeleton />
        </div>
      </>
    );
  }

  if (status === "notfound" || !profileRow) {
    return (
      <div style={{ minHeight: "60vh", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: "#9CA3AF", textAlign: "center", padding: 24 }}>
        <div style={{ fontSize: 40, marginBottom: 12 }}>👤</div>
        <div style={{ fontSize: 18, fontWeight: 800, color: "#F9FAFB", marginBottom: 6 }}>Profile not found</div>
        <div style={{ fontSize: 14 }}>We couldn&apos;t find a user with that username.</div>
      </div>
    );
  }

  // Render the one true profile page for this user, read-only.
  return <ProfilePage key={profileRow.id} overrideUserId={profileRow.id} overrideProfile={profileRow} />;
}
