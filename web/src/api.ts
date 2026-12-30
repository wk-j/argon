export type Outcome = "sending" | "passed" | "failed" | "no_response" | "blocked";

export interface Check {
  kind: "assert" | "capture";
  expression: string;
  expected: string;
  actual: string;
  passed: boolean;
}

export interface Session {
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
  total: number;
  passed: number;
  failed: number;
  no_response: number;
  blocked: number;
  sending: number;
}

/** A method and route, and how a session's requests to it went. */
export interface Endpoint {
  method: string;
  route: string;
  total: number;
  passed: number;
  failed: number;
  no_response: number;
  blocked: number;
  sending: number;
  last_at: number;
  last_failed_at?: number;
  /** Requests that passed after the last failure. */
  passed_since: number;
  /** The worst result in each part of the session's time: 0 none, 1 passed, 2 not answered or blocked, 3 failed. */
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
  session: string;
}

export interface Detail extends Exchange {
  request_body: Body;
  response_body: Body;
  tries: Try[];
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
    history.replaceState(null, "", location.pathname + location.search);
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

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await request(path, { signal })).json() as Promise<T>;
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
