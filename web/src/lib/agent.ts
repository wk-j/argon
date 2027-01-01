import type { Endpoint, Exchange } from "./api";
import { target } from "./format";
import { verdictText } from "./verdict";

export const forAgent = (e: Exchange) =>
  `Look at Argon request #${e.id}, ${e.method} ${target(e.url)}: "${e.why}". Run: argon show ${e.id}`;

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** Points an agent at many requests. The CLI finds text, not routes, so it gets the part before the first {id}. */
export function listForAgent(about: { project: string; session?: string; endpoint?: Endpoint; failed: boolean }) {
  const { project, session, endpoint, failed } = about;
  const what = `${failed ? "failed requests" : "requests"}${endpoint ? ` to ${endpoint.method} ${endpoint.route}` : ""}`;
  const where = `${session ? `session "${session}" of ` : ""}Argon project "${project}"`;
  const flags = [session && `--session ${quoted(session)}`, failed && "--failed", endpoint && `--text ${quoted(endpoint.route.split("{id}")[0]!)}`];
  return `Look at the ${what} in ${where}. Run in that project: ${["argon list", ...flags].filter(Boolean).join(" ")}`;
}

/** One of those that the agent is asked to look at. */
export const openForAgent = (e: Exchange) => `- #${e.id} ${e.method} ${target(e.url)}: "${e.why}", ${verdictText(e)}`;

export const whatToDo = `"argon show ID" prints what was sent and what came back. Find the cause, fix it, and send each again with "argon replay ID".`;
