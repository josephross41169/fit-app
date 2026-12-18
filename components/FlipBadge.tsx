"use client";
// A badge that flips (FIT-90). Front: just the badge art. Tap it and it turns
// over to show the back — the info card (name, description, progress, tier)
// plus a "Details" button for the full badge sheet. Tap the back to flip again.

import { useState } from "react";

export default function FlipBadge({ label, front, back, onDetails, backOverlay }: {
  label: string;
  /** Let the back card hang over whatever is below it instead of making the
   *  cell as tall as the back (used by the trophy-case shelves). */
  backOverlay?: boolean;
  front: React.ReactNode;
  back: React.ReactNode;
  onDetails?: () => void;
}) {
  const [flipped, setFlipped] = useState(false);
  const face: React.CSSProperties = {
    gridArea: "1 / 1", backfaceVisibility: "hidden", WebkitBackfaceVisibility: "hidden",
    minWidth: 0, display: "grid",
  };
  return (
    <div style={{ perspective: 900, display: "grid", minWidth: 0, position: "relative", zIndex: flipped ? 20 : "auto" }}>
      <div
        role="button"
        tabIndex={0}
        aria-pressed={flipped}
        aria-label={flipped ? `${label}: hide details` : `${label}: show details`}
        onClick={() => setFlipped(f => !f)}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setFlipped(f => !f); } }}
        style={{
          display: "grid", position: "relative", cursor: "pointer", minWidth: 0,
          transformStyle: "preserve-3d", transition: "transform 0.5s cubic-bezier(.2,.7,.2,1)",
          transform: flipped ? "rotateY(180deg)" : "none",
        }}
      >
        {/* Front: the badge itself */}
        <div style={{ ...face, alignItems: "center", justifyItems: "center", padding: 6 }} aria-hidden={flipped}>
          {front}
        </div>
        {/* Back: the info card */}
        <div style={backOverlay
          ? { ...face, transform: "rotateY(180deg)", position: "absolute", top: 0, left: 0, right: 0, minHeight: "100%" }
          : { ...face, transform: "rotateY(180deg)", position: "relative" }} aria-hidden={!flipped}>
          {back}
          {onDetails && (
            <button
              onClick={(e) => { e.stopPropagation(); onDetails(); }}
              tabIndex={flipped ? 0 : -1}
              style={{
                position: "absolute", left: 6, top: 6, zIndex: 6,
                fontSize: 11, fontWeight: 900, padding: "6px 12px", borderRadius: 99, border: "none",
                background: "rgba(0,0,0,0.65)", color: "#fff", cursor: "pointer", whiteSpace: "nowrap",
              }}
            >Details ›</button>
          )}
        </div>
      </div>
    </div>
  );
}
