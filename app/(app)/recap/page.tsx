"use client";

// ─── app/(app)/recap/page.tsx ──────────────────────────────────────────────
// Monthly recap for the current month (swipe-through cards). Other months:
// /recap/YYYY-MM, or the ‹ › arrows at the top of the recap.

import RecapCarousel from "@/components/recap/RecapCarousel";

export default function RecapPage() {
  return <RecapCarousel />;
}
