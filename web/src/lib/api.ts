
export type Outcome = "sending" | "passed" | "failed" | "no_response" | "blocked";

export interface Check {
  kind: "assert" | "capture";
  expression: string;
  expected: string;
  actual: string;
  passed: boolean;
}

/** How requests went. */
export interface Tally {
  total: number;
  passed: number;
  failed: number;
  no_response: number;
  blocked: number;
  sending: number;
}

export interface Session extends Tally {
  id: number;
  project: string;
  machine: string;
  directory: string;
  title: string;
  agent: string;
  pinned: boolean;
  started_at: number;
  last_at: number;
  envs: string[];
  /** How many questions last asked here are not answered as expected. */
  open: number;
  /** What requests were sent to, in order of first use. */
  resources: Used[];
}

export interface Used {
  name: string;
  /** The worst outcome of its open questions. */
  open?: Outcome;
}

/** A method and route, and how the requests to it went. */
export interface Endpoint extends Tally {
  method: string;
  route: string;
  resource: string;
  last_at: number;
  last_failed_at?: number;
  /** Requests that passed after the last failure. */
  passed_since: number;
  /** The worst result in each part of the time: 0 none, 1 passed, 2 not answered or blocked, 3 failed. */
  trend: number[];
}

export type Headers = [string, string][];

export interface Exchange {
  id: number;
  session_id: number;
  project: string;
  session: string;
  machine: string;
  agent: string;
  redirect_from?: number;
  replay_of?: number;
  state: "blocked" | "sending" | "done" | "failed" | "interrupted";
  outcome: Outcome;
  env: string;
  why: string;
  method: string;
  url: string;
  resource: string;
  hurl?: string;
  request_headers?: Headers;
  status?: number;
  response_headers?: Headers;
  error?: string;
  created_at: number;
  duration_ms: number;
  checks: Check[];
}

export interface Body {
  text: string;
  hash: string;
  size: number;
  cut: boolean;
}

export interface Try {
  id: number;
  outcome: Outcome;
  status: number;
  created_at: number;
  duration_ms: number;
  why: string;
  session_id: number;
  session: string;
}

export interface Detail extends Exchange {
  request_body: Body;
  response_body: Body;
  /** Of the question it asks, oldest first. */
  tries: Try[];
}

/** What happened: requests that passed, a question that broke, or one that was fixed. */
export type Item = Run | Broke | Fixed;

export interface Run {
  kind: "run";
  at: number;
  count: number;
  /** The range of its requests. */
  first: number;
  last: number;
  resources: string[];
  /** Only when it is one request. */
  exchange?: Exchange;
}

export interface Broke {
  kind: "broke";
  at: number;
  exchange: Exchange;
  /** The same for the item that fixes it. */
  line: number;
  /** Tries after the first that did not pass either. */
  tries?: number;
  /** The last of them. */
  latest?: Exchange;
  /** They did not all end the same way. */
  varied?: boolean;
  /** How often it broke, when it comes and goes. */
  times?: number;
  open?: boolean;
  /** The try that passed, in another session. */
  later?: Try;
}

export interface Fixed {
  kind: "fixed";
  at: number;
  exchange: Exchange;
  /** The last try that did not pass. */
  before: Exchange;
  /** When it broke. */
  since: number;
  line?: number;
  tries?: number;
}

export interface StoryData {
  items: Item[];
  /** How many of the earliest were left out. */
  skipped: number;
  sending: Exchange[];
}

/** A request that is over, on the Live page. */
export interface Mark {
  id: number;
  /** When it was over. */
  at: number;
  took_ms: number;
  outcome: Outcome;
  status?: number;
  /** GET /v1/orders/{id} */
  request: string;
  why: string;
}

export interface LiveWait {
  exchange: Exchange;
  /** How long the endpoint takes when all is well. */
  usual_ms?: number;
  /** When argon gives up. */
  limit_ms?: number;
}

/** A question that is not answered as expected. */
export interface LiveOpen {
  /** The first of the tries that did not pass. */
  broke: Mark;
  /** When that was sent. */
  since: number;
  tries: number;
  /** The tries after it, of the last minute. */
  again: Mark[];
  last: Exchange;
}

export interface LiveFixed {
  broke: Mark;
  since: number;
  again: Mark[];
  at: number;
  /** The last try that did not pass. */
  before: Exchange;
  exchange: Exchange;
}

/** What is happening in a project now. */
export interface LiveProject {
  name: string;
  /** When its latest request was sent. */
  last_at: number;
  waiting: LiveWait[];
  open: LiveOpen[];
  /** How many are open, also those that were left out. */
  opened: number;
  fixed: LiveFixed[];
  /** What was answered in the last minute. */
  marks: Mark[];
}

export interface Totals {
  requests: number;
  questions: number;
  resources: number;
  broke: number;
  fixed: number;
  /** The median from breaking to a fix. */
  fix_ms?: number;
  /** At the end of the time. */
  open: number;
}

/** A question that broke, was fixed, and broke again. */
export interface Again {
  /** The request that broke last. */
  last: Exchange;
  open: boolean;
  breaks: number;
  /** Tries that all passed, or all did not, in turn. Oldest first. */
  course: { passed: boolean; count: number; from: number }[];
  /** Of the server, when it changed as it broke last. */
  version?: string;
}

/** An endpoint that needs much longer for an answer than it did. */
export interface Slower {
  endpoint: string;
  resource: string;
  before_ms: number;
  after_ms: number;
  /** So is the answer. */
  larger: boolean;
  points: { id: number; at: number; took_ms: number }[];
  /** The first of the points after it got slower. */
  split: number;
}

/** Several resources that broke at once. */
export interface Outage {
  parts: { resource: string; id: number; at: number; outcome: Outcome }[];
  open: number;
  /** Until the last of them was fixed, when all are. */
  fix_ms?: number;
}

export interface ReportData {
  now: Totals;
  before: Totals;
  again: Again[];
  slower: Slower[];
  together?: Outage;
  /** Last tried first, and not all when there are many. */
  open: LiveOpen[];
  held: { resource: string; in_a_row: number; mended: boolean }[];
}

/** What the requests to a resource expected of it. */
export interface Asked {
  resource: string;
  requests: number;
  /** That it works, wrong input, not allowed, not there, conflict. Null when it cannot be asked of the resource. */
  kinds: ({ count: number; open?: number; id?: number } | null)[];
}

export interface Stretch {
  from: number;
  to: number;
  column: number;
  columns: number;
}

export interface Cell {
  column: number;
  count: number;
  /** The worst. */
  outcome: Outcome;
  id: number;
  slowest: number;
}

export interface Row {
  resource: string;
  total: number;
  failed: number;
  no_response: number;
  blocked: number;
  cells: Cell[];
}

export interface Trouble {
  id: number;
  at: number;
  column: number;
  row: number;
  outcome: Outcome;
  why: string;
}

export interface TimelineData {
  columns: number;
  stretches: Stretch[];
  rows: Row[];
  troubles: Trouble[];
  together?: { at: number; id: number; column: number; columns: number; resources: number };
}

export interface Line {
  op: " " | "-" | "+";
  text: string;
}

export interface Comparison {
  a: Exchange;
  b: Exchange;
  request: Line[];
  headers: Line[];
  response: Line[];
}

export interface Info {
  version: string;
  user: string;
  /** The command that installs the CLI from this server, when it offers one. */
  install?: string;
}

const tokenKey = "argon-token";

/** Moves the token from the URL, where it would be bookmarked, to this tab. */
export function takeToken() {
  const found = /^#token=(.+)$/.exec(location.hash);
  if (found?.[1]) {
    sessionStorage.setItem(tokenKey, found[1]);
    history.replaceState(history.state, "", location.pathname + location.search);
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  let response: Response;
  const token = sessionStorage.getItem(tokenKey); // a server on a tailnet needs none
  try {
    response = await fetch(path, { ...init, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ApiError(0, "argon is not answering");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, body?.error ?? response.statusText);
  }
  return response;
}

export async function get<T>(path: string): Promise<T> {
  return (await request(path)).json() as Promise<T>;
}

/** Calls changed() after each write to the history, until signal aborts. */
export async function watch(changed: () => void, connected: () => void, signal: AbortSignal) {
  const response = await request("/api/events", { signal });
  connected();
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value.includes("data:")) changed();
  }
}
