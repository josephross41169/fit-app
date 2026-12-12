"use client";
// components/ShareMonthSheet.tsx
// ─────────────────────────────────────────────────────────────────────────────
// "Share your month" — same screen as Share your day (preview, Story/Post,
// Save image, Share…) with a month picker on top. Loads that month's workout
// + wellness logs and badges, builds the card with lib/monthCard.ts and the
// image is drawn by /api/share-card.
// ─────────────────────────────────────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase";
import { buildMonthCard } from "@/lib/monthCard";
import type { ShareFormat } from "@/lib/shareCard";
import ShareCardSheet from "./ShareCardSheet";

type Owner = { name: string; username?: string; avatarUrl?: string | null };

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

export default function ShareMonthSheet({ userId, owner, onClose }: { userId: string; owner: Owner; onClose: () => void }) {
  // The current month can only be shared in its last 7 days (it shows
  // whatever's logged so far). Otherwise the list starts at last month.
  // Always 6 months, newest first.
  const { months, unlockDate } = useMemo(() => {
    const now = new Date();
    const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const lastWeek = now.getDate() > daysInMonth - 7;
    const first = lastWeek ? 0 : 1;
    return {
      months: Array.from({ length: 6 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - first - i, 1)),
      unlockDate: lastWeek ? null : new Date(now.getFullYear(), now.getMonth(), daysInMonth - 6),
    };
  }, []);
  const [month, setMonth] = useState<Date>(months[0]);
  const [data, setData] = useState<{ key: string; logs: any[]; badges: any[] } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const key = monthKey(month);
    setFailed(false);
    (async () => {
      const start = new Date(month.getFullYear(), month.getMonth(), 1);
      const end = new Date(month.getFullYear(), month.getMonth() + 1, 0, 23, 59, 59, 999);
      const base = "log_type, logged_at, created_at, exercises, cardio, workout_duration_min, workout_category, wellness_type, wellness_duration_min";
      const q = (cols: string) => (supabase as any).from("activity_logs").select(cols)
        .eq("user_id", userId).in("log_type", ["workout", "wellness"])
        .gte("logged_at", start.toISOString()).lte("logged_at", end.toISOString())
        .order("logged_at", { ascending: true }).limit(1000);
      try {
        // muscle_groups / wellness_emoji are newer columns — retry without them if missing.
        let res = await q(base + ", muscle_groups, wellness_emoji");
        if (res.error) res = await q(base);
        const b = await (supabase as any).from("badges").select("badge_id, earned_at")
          .eq("user_id", userId).gte("earned_at", start.toISOString()).lte("earned_at", end.toISOString());
        if (cancelled) return;
        if (res.error) { setFailed(true); return; }
        setData({ key, logs: res.data || [], badges: b.data || [] });
      } catch { if (!cancelled) setFailed(true); }
    })();
    return () => { cancelled = true; };
  }, [month, userId]);

  const ready = data && data.key === monthKey(month);
  const cardFor = useCallback(
    (format: ShareFormat) => (ready ? buildMonthCard(data!.logs, data!.badges, owner, month, format) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ready, data, month, owner.name, owner.username, owner.avatarUrl],
  );

  const chip = (on: boolean): React.CSSProperties => ({
    flexShrink: 0, padding: "8px 14px", borderRadius: 999, border: `1.5px solid ${on ? "#4A9D6E" : "#1B231E"}`,
    background: on ? "#1F5F3F" : "#111", color: on ? "#fff" : "#F0F0F0", fontWeight: 800, fontSize: 13, cursor: "pointer",
  });

  const picker = (
    <>
      <div style={{ fontSize: 11, fontWeight: 900, letterSpacing: 1, color: "#9CA3AF", textTransform: "uppercase", margin: "16px 0 8px" }}>Month</div>
      <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2 }}>
        {months.map(m => (
          <button key={monthKey(m)} style={chip(monthKey(m) === monthKey(month))} onClick={() => setMonth(m)}>
            {m.toLocaleString("en-US", { month: "short" })}{m.getFullYear() !== new Date().getFullYear() ? ` ${m.getFullYear()}` : ""}
          </button>
        ))}
      </div>
      {unlockDate && (
        <div style={{ fontSize: 12, color: "#9CA3AF", fontWeight: 700, marginTop: 8 }}>
          {unlockDate.toLocaleString("en-US", { month: "long" })} unlocks to share on {unlockDate.toLocaleString("en-US", { month: "short", day: "numeric" })}.
        </div>
      )}
      {failed && <div style={{ fontSize: 12, color: "#FCA5A5", fontWeight: 700, marginTop: 8 }}>Couldn&apos;t load that month. Check your connection and try again.</div>}
    </>
  );

  return (
    <ShareCardSheet
      owner={owner}
      onClose={onClose}
      cardFor={cardFor}
      title="Share your month"
      fileBase={`livelee-${month.toLocaleString("en-US", { month: "long" }).toLowerCase()}-${month.getFullYear()}`}
      extra={picker}
    />
  );
}
