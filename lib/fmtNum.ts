// Keeps numbers short on screen (FIT-84). Synced workouts can carry values
// like 30.283333333333335; nothing should show more than a few digits.

/** Round a number to a short, readable form: under 10 → up to 2 decimals,
 *  under 100 → up to 1 decimal, otherwise a whole number. */
export function shortNum(n: number): string {
  if (!isFinite(n)) return "0";
  const a = Math.abs(n);
  const d = a < 10 ? 2 : a < 100 ? 1 : 0;
  const r = Math.round(n * 10 ** d) / 10 ** d;
  return String(r);
}

/** Tidy any value for display. Numbers are shortened; strings keep their text
 *  but any long decimal inside them ("30.2833333 min") is shortened too. */
export function tidyNum(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "number") return shortNum(v);
  return String(v).replace(/-?\d+\.\d{3,}/g, m => shortNum(parseFloat(m)));
}
