import type { Detail, Try } from "./api";

/** Whether what it asks was answered as expected at one time, and not at another. */
export const turned = (e: Detail) => e.tries.some((t) => t.outcome === "passed") && e.tries.some((t) => t.outcome !== "passed");

/** The try to compare with: the next one after a failure, otherwise the one before. */
export function neighbour(e: Detail): Try | undefined {
  const at = e.tries.findIndex((t) => t.id === e.id);
  if (at < 0) return undefined;
  return (e.outcome === "failed" && e.tries[at + 1]) || e.tries[at - 1] || e.tries[at + 1];
}

export const comparePath = (a: { id: number }, b: { id: number }) => `/compare/${Math.min(a.id, b.id)}/${Math.max(a.id, b.id)}`;
