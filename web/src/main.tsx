import { StrictMode, Suspense, useMemo, useState, ViewTransition } from "react";
import { createRoot } from "react-dom/client";
import { type Exchange, type Info, type Session, takeToken } from "./api";
import { CastContext, castOf, Creatures } from "./creatures";
import { plural, projectPath } from "./format";
import { ask, type Connection, followLinks, type Place, Shown, useApi, useArrival, useLive, usePlace } from "./hooks";
import { LiveHead, LivePage } from "./live";
import { LookMenu } from "./look";
import { ComparePage, EndpointsPage, InstallPage, Projects, RequestPage, SessionMenu, Sessions, usedBy } from "./pages";
import { GapsPage, ReportPage, WeekPicker, weekOf } from "./report";
import { StoryPage } from "./story";
import { TimelinePage } from "./timeline";
import { TurnPage } from "./turn";
import { Icon, Link, Loading, Notice, SearchBox } from "./ui";
import "./fonts.css";
import "./themes.css";
import "./styles.css";
import "./pages.css";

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

function parse(path: string): Route {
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
const views = [
  ["story", "Story"],
  ["timeline", "Timeline"],
  ["endpoints", "Endpoints"],
  ["report", "Report"], // of projects only
] as const;

function viewOf(search: string, ofProject: boolean): (typeof views)[number][0] | "gaps" {
  const about = new URLSearchParams(search);
  if (about.has("endpoint") || about.has("result")) return "endpoints";
  const asked = about.get("view");
  if (asked === "gaps" && ofProject) return asked;
  return views.find(([key]) => key === asked && (key !== "report" || ofProject))?.[0] ?? "story";
}

function App() {
  const { connection, denied } = useLive();
  const [query, setQuery] = useState("");
  const { place, pending, arriving } = usePlace();
  if (denied)
    return (
      <main className="alone">
        {denied.status === 401 ? (
          <Notice title="Open the URL that argon serve printed">
            <p>It changes each time argon serve starts, and this tab does not have the current one.</p>
          </Notice>
        ) : (
          <Notice title="You cannot use this argon">
            <p>It answered: {denied.message}.</p>
          </Notice>
        )}
      </main>
    );
  return (
    <Shown value={place}>
      {/* A page fades in over the one before it. New requests appear on it without that. */}
      <ViewTransition default={arriving ? "auto" : "none"}>
        <div className="app" aria-busy={pending}>
          <Creatures />
          <Suspense fallback={<Loading />}>
            <Shell place={place} query={query} onQuery={setQuery} connection={connection} />
          </Suspense>
        </div>
      </ViewTransition>
    </Shown>
  );
}

function Shell(props: { place: Place; query: string; onQuery: (q: string) => void; connection: Connection }) {
  const { place, query, onQuery, connection } = props;
  const route = parse(place.path);
  const about = route.page === "request" || route.page === "turn" ? route.id : route.page === "compare" ? route.b : undefined;
  const aboutPath = about ? `/api/exchanges/${about}` : null;
  // All at once: each useApi waits for its answer before the next one asks.
  for (const path of ["/api/sessions", "/api/info", aboutPath]) if (path) ask(path);
  const { data: all, error } = useApi<Session[]>("/api/sessions");
  const { data: info } = useApi<Info>("/api/info");
  const { data: matches } = useApi<Session[]>(query ? `/api/sessions?q=${encodeURIComponent(query)}` : null);
  const { data: exchange } = useApi<Exchange>(aboutPath);
  useArrival(place);
  const cast = useMemo(() => castOf(all ?? []), [all]);
  const [pausedAt, setPausedAt] = useState<number>(); // of the Live page

  const sessionId = route.page === "session" ? route.id : exchange?.session_id;
  const session = all?.find((s) => s.id === sessionId);

  // A page is about one project. Only the list to choose from, at /, names them all.
  const projects = [...new Set(all?.map((s) => s.project))];
  const page = route.page === "home" && projects.length === 1 ? "project" : route.page;
  const project = route.page === "project" ? route.name : page === "project" ? projects[0] : session?.project;
  const own = all?.filter((s) => s.project === project) ?? [];
  const listed = query ? matches?.filter((s) => s.project === project) : own;
  const inProject = page === "project" || page === "session" || about !== undefined;
  const single = page === "project" && own.length === 1 ? own[0] : undefined; // a project of one session is that session
  const open = route.page === "session" ? session : single;
  // What was searched for is a list of requests, so it is shown as one.
  const view = query ? "endpoints" : viewOf(place.search, page === "project");
  const week = weekOf(place.search);
  const since = Math.min(...own.map((s) => s.started_at));
  const viewed = project !== undefined && own.length > 0 && (open !== undefined || page === "project");
  const live = route.page === "live" && all !== undefined && all.length > 0;
  const install = info?.install && route.page === "home" && (
    <Link to="/install" className="go">
      Install the CLI
      <Icon name="chevron" />
    </Link>
  );

  let content;
  if (route.page === "unknown") content = <Notice title="There is no such page" />;
  else if (route.page === "install") content = <InstallPage info={info} />;
  else if (route.page === "request") content = <RequestPage id={route.id} />;
  else if (route.page === "turn") content = <TurnPage key={route.id} id={route.id} />;
  else if (route.page === "compare") content = <ComparePage a={route.a} b={route.b} />;
  else if (!all) content = <Notice title={error.message} />;
  else if (all.length === 0) content = <InstallPage info={info} first />;
  else if (live) content = <LivePage key={query} query={query} sessions={all} connection={connection} pausedAt={pausedAt} onPause={setPausedAt} />;
  else if (page === "home") content = <Projects sessions={(query && matches) || all} query={query} install={install} />;
  else if (viewed) {
    const about = open ? [open] : own;
    const key = `${open?.id ?? project} ${query}`;
    if (view === "story") content = <StoryPage key={key} project={project} session={open} used={usedBy(about)} />;
    else if (view === "timeline") content = <TimelinePage key={key} project={project} session={open} />;
    else if (view === "report") content = <ReportPage key={`${key} ${week.until}`} project={project} week={week} lastAt={Math.max(...own.map((s) => s.last_at))} />;
    else if (view === "gaps") content = <GapsPage key={key} project={project} sessions={own.length} />;
    else content = <EndpointsPage key={key} project={project} session={open} envs={[...new Set(about.flatMap((s) => s.envs))]} query={query} />;
  } else
    content = (
      <Notice title={page === "project" ? `Nothing is recorded for project “${project}”` : "This session is no longer in the history"}>
        <Link to="/" className="go back">
          <Icon name="chevron" />
          All projects
        </Link>
      </Notice>
    );

  return (
    <CastContext value={cast}>
      <header className="top">
        <div className="places">
          <Link to="/" className="brand">
            <img src="/icon.svg" alt="" width="20" height="20" />
            argon
          </Link>
          {/* Its dot says whether this page is told of new requests. */}
          <Link to="/live" className={`to-live ${connection}`} aria-current={route.page === "live" ? "page" : undefined} title="The requests of all projects, as they happen">
            <span role="status">{connection === "offline" ? "Not connected" : "Live"}</span>
          </Link>
        </div>
        <div className="bar">
          {viewed ? (
            <div className="head">
              <h1 title={open?.title}>{open?.title ?? "All sessions"}</h1>
              {open && <SessionMenu key={open.id} session={open} />}
            </div>
          ) : live ? (
            <LiveHead sessions={all} pausedAt={pausedAt} onPause={setPausedAt} />
          ) : (
            session && (
              <Link to={`/session/${session.id}`} className="go back">
                <Icon name="chevron" />
                <span>{session.title}</span>
              </Link>
            )
          )}
          {page === "project" && install}
          <SearchBox value={query} onChange={onQuery} />
          <LookMenu />
        </div>
        {viewed && (
          <nav className="views" aria-label="Views">
            {open && !single && (
              // Where there is room, the list of sessions is beside the page.
              <Link to={projectPath(open.project)} className="up">
                {open.project}
              </Link>
            )}
            {query ? (
              <span>Requests that match “{query}”</span>
            ) : (
              views.map(
                ([key, label], i) =>
                  (key !== "report" || page === "project") && (
                    <Link key={key} to={i ? `${place.path}?view=${key}` : place.path} aria-current={key === view || (key === "report" && view === "gaps") ? "page" : undefined}>
                      {label}
                    </Link>
                  ),
              )
            )}
            {(view === "report" || view === "gaps") && <WeekPicker path={place.path} week={view === "report" ? week : undefined} since={since} />}
          </nav>
        )}
      </header>
      <main className="layout" data-page={page}>
        {all && all.length > 0 && inProject && (
          <nav className="sidebar" aria-label="Sessions">
            {project && own.length > 0 && <h2>{project}</h2>}
            {query && listed && <p className="matches">{plural(listed.length, "session")} with a match</p>}
            {project && listed && <Sessions project={project} all={own} listed={listed} current={single?.id ?? (page === "project" ? "all" : session?.id)} />}
          </nav>
        )}
        {live && <div className="margin" />}
        <div className="content">{content}</div>
      </main>
    </CastContext>
  );
}

takeToken();
followLinks();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
