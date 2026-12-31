import type { Asked } from "./api";

/** The kinds of question, in the order of Asked: their name, the statuses they expect, and how an agent is told of them. */
export const kinds = [
  ["Works", "2xx", "that it works"],
  ["Wrong input", "400 422", "wrong input, such as a value that is missing, too large or of another type (400, 422)"],
  ["Not allowed", "401 403", "a request without permission, or by somebody else (401, 403)"],
  ["Not there", "404", "something that does not exist (404)"],
  ["Conflict", "409", "the same thing twice, or in the wrong order (409)"],
] as const;

/** Asks an agent to try them. */
export const gapTask = (gaps: Asked[]) => `Nobody has asked these yet:
${gaps.map((a) => `- ${a.resource}: ${a.kinds.flatMap((k, i) => (k?.count === 0 ? [kinds[i]![2]] : [])).join("; ")}`).join("\n")}
Look at what was sent before with "argon list --text PATH", then ask each with "argon send", with --why for the question and --expect for the status that the API should answer. Skip what cannot happen with this API.`;

/** How many of them nobody asked. */
export const missing = (a: Asked) => a.kinds.filter((k) => k?.count === 0).length;

/** The first of them. */
export const firstMissing = (a: Asked) => kinds[a.kinds.findIndex((k) => k?.count === 0)]!;
