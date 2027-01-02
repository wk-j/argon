
type Route =
  | { page: "home" }
  | { page: "install" }
  | { page: "live" }
  | { page: "project"; name: string }
  | { page: "session"; id: number }
  | { page: "request"; id: number }
  | { page: "turn"; id: number }
  | { page: "compare"; a: number; b: number }
  | { page: "unknown" };

export function parse(path: string): Route {
  if (path === "/") return { page: "home" };
  if (path === "/install") return { page: "install" };
  if (path === "/live") return { page: "live" };
  const one = /^\/(session|request|turn)\/(\d+)$/.exec(path);
  if (one) return { page: one[1] as "session" | "request" | "turn", id: Number(one[2]) };
  const two = /^\/compare\/(\d+)\/(\d+)$/.exec(path);
  if (two) return { page: "compare", a: Number(two[1]), b: Number(two[2]) };
  const project = /^\/project\/([^/]+)$/.exec(path);
  try {
    if (project) return { page: "project", name: decodeURIComponent(project[1]!) };
  } catch {} // a stray % in a typed address
  return { page: "unknown" };
}

/** The ways to look at a session or project. The first is shown unless the address says otherwise. */
export const views = [
  ["story", "Story"],
  ["timeline", "Timeline"],
  ["endpoints", "Endpoints"],
  ["report", "Report"], // of projects only
] as const;

export function viewOf(search: string, ofProject: boolean): (typeof views)[number][0] | "gaps" {
  const about = new URLSearchParams(search);
  // An endpoint is shown as its requests, unless the address names another view of it.
  const asked = about.get("view") ?? (about.has("endpoint") || about.has("result") ? "endpoints" : undefined);
  if (asked === "gaps" && ofProject) return asked;
  return views.find(([key]) => key === asked && (key !== "report" || ofProject))?.[0] ?? "story";
}
