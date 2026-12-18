// Accountability groups ("crews"): the options asked during signup and the
// rules for who gets matched together. Pure data — used by onboarding, the
// /crew page and the crew_* actions in /api/db.

export type CrewFocus = "lifting" | "cardio" | "competition" | "health";

export const CREW_FOCUS: { id: CrewFocus; label: string; sub: string }[] = [
  { id: "lifting", label: "Lifting", sub: "Building strength and muscle" },
  { id: "cardio", label: "Cardio", sub: "Running, swimming, cycling and more" },
  { id: "competition", label: "Competition / event", sub: "Training for a race, meet or event" },
  { id: "health", label: "General health", sub: "Moving more, feeling better, staying consistent" },
];

export const CREW_CARDIO: { id: string; label: string }[] = [
  { id: "running", label: "Running" },
  { id: "swimming", label: "Swimming" },
  { id: "cycling", label: "Cycling" },
  { id: "rowing", label: "Rowing" },
  { id: "walking", label: "Walking & hiking" },
  { id: "other", label: "Other cardio" },
];

/** Crews hold 3–5 people. */
export const CREW_MIN = 3;
export const CREW_MAX = 5;

/** People only match within the same key: focus, plus cardio type for cardio. */
export function crewKey(focus: string | null | undefined, cardioType?: string | null): string | null {
  if (!focus) return null;
  if (focus === "cardio") return `cardio:${cardioType || "other"}`;
  return focus;
}

export function crewLabel(key: string | null | undefined): string {
  if (!key) return "Crew";
  if (key.startsWith("cardio:")) {
    const t = CREW_CARDIO.find((c) => c.id === key.slice(7));
    return t ? t.label : "Cardio";
  }
  return CREW_FOCUS.find((f) => f.id === key)?.label || "Crew";
}
