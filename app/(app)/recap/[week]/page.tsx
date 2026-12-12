"use client";

// ─── app/(app)/recap/[week]/page.tsx ───────────────────────────────────────
// Deep-link route for the MONTHLY recap: /recap/2026-11 shows November 2026.
// (The folder is still named [week] from the old weekly recap, so the mobile
// shell route keeps working.) A full date like /recap/2026-11-14 shows the
// month containing that date, so old weekly links still land somewhere useful.

import { useShellParams } from "@/lib/shellRoutes";
import RecapCarousel from "@/components/recap/RecapCarousel";

export default function RecapMonthPage() {
  const params = useShellParams<{ week: string }>();
  const p = params?.week || "";

  let monthStart: Date | undefined = undefined;
  const m = p.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/);
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, 1);
    if (!isNaN(d.getTime())) monthStart = d;
  }

  if (!monthStart) {
    return (
      <div style={{ minHeight: "100vh", background: "#0D0D0D", padding: 40, textAlign: "center", color: "#FCA5A5" }}>
        Invalid month. Use /recap/YYYY-MM.
      </div>
    );
  }

  return <RecapCarousel monthStart={monthStart} />;
}
