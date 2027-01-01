import type { Session, Used } from "./api";
import { tones } from "./format";

/** How many requests are asked for at a time. */
export const pageSize = 100;

/** The part of a query that says which requests it is about: those of a project, or of one session of it. */
export const scopeOf = (project: string, session?: Session): Record<string, string> => ({ project, ...(session && { session: String(session.id) }) });

/** What the sessions sent requests to, each once. */
export function usedBy(sessions: Session[]): Used[] {
  const all = new Map<string, Used>();
  for (const s of [...sessions].sort((a, b) => a.id - b.id)) for (const r of s.resources) if (r.open || !all.has(r.name)) all.set(r.name, r);
  return [...all.values()];
}

/** What the sessions sent requests to, oldest first, for Cast: each keeps its creature when new ones come. */
export const namesOf = (sessions: Session[]) => [...new Set([...sessions].sort((a, b) => a.id - b.id).flatMap((s) => s.resources.map((r) => r.name)))];

/** The same as faces. Those with something open come first. */
export const facesOf = (used: Used[]) => [...used].sort((a, b) => Number(!a.open) - Number(!b.open)).map(({ name, open }) => ({ name, tone: tones[open || "passed"] }));

/** An agent that sent nothing for longer is not at work. */
export const atWorkFor = 5 * 60_000;

export const atWork = (s: Session, now: number) => s.sending > 0 || now - s.last_at < atWorkFor;
