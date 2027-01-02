import type { Endpoint, Outcome, Tally } from "./api";
import { count, dateTime, plural, tally } from "./format";

export interface Counts extends Tally {
  last_at: number;
  trend: number[];
}

/** Names an endpoint in the page's URL and in the filter. */
export const nameOf = (e: Endpoint) => `${e.method} ${e.route}`;

/** The part of a query that says which endpoint it is about, from the name of one. */
export function endpointOf(name: string) {
  const end = name.indexOf(" ");
  return { method: name.slice(0, end), route: name.slice(end + 1) };
}

/** What went wrong, worst first. */
export const problems = [
  ["failed", "Failed"],
  ["no_response", "No response"],
  ["blocked", "Blocked"],
] as const satisfies [Outcome, string][];

/** Several endpoints as one. */
export function sum(list: Endpoint[]): Counts {
  const all: Counts = { ...tally(list), last_at: 0, trend: [] };
  for (const e of list) {
    all.last_at = Math.max(all.last_at, e.last_at);
    e.trend.forEach((level, i) => {
      all.trend[i] = Math.max(all.trend[i] ?? 0, level);
    });
  }
  return all;
}

/** Trouble first; the rest by name, so rows do not move while requests arrive. */
const compare = (a: Tally, b: Tally, nameA: string, nameB: string) =>
  b.failed - a.failed || b.no_response - a.no_response || b.blocked - a.blocked || nameA.localeCompare(nameB, undefined, { numeric: true });

export function byResource(list: Endpoint[]) {
  const groups = new Map<string, Endpoint[]>();
  for (const e of list) {
    const group = groups.get(e.resource);
    if (group) group.push(e);
    else groups.set(e.resource, [e]);
  }
  return [...groups]
    .map(([name, endpoints]) => ({
      name,
      endpoints: endpoints.sort((a, b) => compare(a, b, `${a.route} ${a.method}`, `${b.route} ${b.method}`)),
      counts: sum(endpoints),
    }))
    .sort((a, b) => compare(a.counts, b.counts, a.name, b.name));
}

/** All that is known of a row, for a pointer resting on it and for screen readers. */
export const inWords = (name: string, c: Tally & { last_at: number }) =>
  [
    name,
    plural(c.total, "request"),
    ...problems.filter(([key]) => c[key]).map(([key, label]) => `${count(c[key])} ${label.toLowerCase()}`),
    `last at ${dateTime(c.last_at)}`,
  ].join(", ");

/** How the requests to a resource went, as its creature shows it. */
export const worst = (c: Tally): Outcome => problems.find(([key]) => c[key])?.[0] ?? "passed";
