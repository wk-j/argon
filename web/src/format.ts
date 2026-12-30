import type { Endpoint, Exchange, Outcome, Tally } from "./api";

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat("en-GB", { weekday: "short" });

export const time = (ms: number) => clock.format(ms);

export const dateTime = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString() ? time(ms) : `${day.format(ms)} ${time(ms)}`;

const minute = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** The time today, or else the day. */
export const shortTime = (ms: number) => (new Date(ms).toDateString() === new Date().toDateString() ? minute : day).format(ms);

export function ago(ms: number, now: number) {
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return minutes < 6 * 24 * 60 ? weekday.format(ms) : day.format(ms);
}

export function duration(ms: number) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ${Math.floor((ms % 60_000) / 1000)}s`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)} days`;
}

export function bytes(n: number) {
  if (n < 1024) return `${n} bytes`;
  return n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const count = (n: number) => n.toLocaleString("en-US");

export const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;

/** The path and query of a URL, which is what tells requests in a session apart. */
export function target(url: string) {
  const rest = url.replace(/^https?:\/\/[^/?#]*/, "");
  return rest.startsWith("/") ? rest : `/${rest}`;
}

/** What a route is about: its first part, after any /api or version. */
export const resource = (route: string) => /^(?:\/(?:api|v\d+))*\/[^/]*/.exec(route)?.[0] ?? route;

const statusNames: Record<number, string> = {
  200: "OK", 201: "Created", 202: "Accepted", 204: "No Content", 301: "Moved", 302: "Found", 303: "See Other",
  304: "Not Modified", 307: "Temporary Redirect", 308: "Permanent Redirect", 400: "Bad Request", 401: "Unauthorized",
  403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 410: "Gone", 413: "Too Large",
  415: "Unsupported Media Type", 422: "Unprocessable Content", 429: "Too Many Requests", 500: "Internal Server Error",
  502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
};

/** What came back, in a word or two. */
export function result(e: Pick<Exchange, "outcome"> & { status?: number; state?: string }, long = false) {
  if (e.outcome === "sending") return "Sending";
  if (e.outcome === "blocked") return "Not sent";
  if (e.status) {
    const name = long ? statusNames[e.status] : undefined;
    return name ? `${e.status} ${name}` : String(e.status);
  }
  return e.state === "interrupted" ? "Interrupted" : "No response";
}

export type Tone = "pass" | "fail" | "quiet" | "blocked" | "running";

export const tones: Record<Outcome, Tone> = {
  passed: "pass",
  failed: "fail",
  no_response: "quiet",
  blocked: "blocked",
  sending: "running",
};

export function tally(list: Tally[]): Tally {
  const all: Tally = { total: 0, passed: 0, failed: 0, no_response: 0, blocked: 0, sending: 0 };
  for (const one of list) for (const key of Object.keys(all) as (keyof Tally)[]) all[key] += one[key];
  return all;
}

export function summary(s: Tally): { text: string; tone?: Tone } {
  const total = plural(s.total, "request");
  if (s.sending) return { text: `${total} · sending`, tone: "running" };
  if (s.failed) return { text: `${total} · ${count(s.failed)} failed`, tone: "fail" };
  if (s.no_response) return { text: `${total} · ${s.no_response} no response`, tone: "quiet" };
  if (s.blocked) return { text: `${total} · ${s.blocked} blocked`, tone: "blocked" };
  return { text: s.total ? `${total} · all passed` : "no requests" };
}

export const projectPath = (name: string) => `/project/${encodeURIComponent(name)}`;

export const forAgent = (e: Exchange) =>
  `Look at argon request #${e.id}, ${e.method} ${target(e.url)}: "${e.why}". Run: argon show ${e.id}`;

const quoted = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** Points an agent at many requests. The CLI finds text, not routes, so it gets the part before the first {id}. */
export function listForAgent(about: { project: string; session?: string; endpoint?: Endpoint; failed: boolean }) {
  const { project, session, endpoint, failed } = about;
  const what = `${failed ? "failed requests" : "requests"}${endpoint ? ` to ${endpoint.method} ${endpoint.route}` : ""}`;
  const where = `${session ? `session "${session}" of ` : ""}argon project "${project}"`;
  const flags = [session && `--session ${quoted(session)}`, failed && "--failed", endpoint && `--text ${quoted(endpoint.route.split("{id}")[0]!)}`];
  return `Look at the ${what} in ${where}. Run in that project: ${["argon list", ...flags].filter(Boolean).join(" ")}`;
}
