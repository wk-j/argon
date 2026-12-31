import { StrictMode, Suspense, useState, ViewTransition } from "react";
import { createRoot } from "react-dom/client";
import { type Exchange, type Info, type Session, takeToken } from "./api";
import { plural, projectPath } from "./format";
import { ask, followLinks, type Place, Shown, useApi, useArrival, useLive, usePlace } from "./hooks";
import { LivePage } from "./live";
import { LookMenu } from "./look";
import { ComparePage, InstallPage, ProjectPage, Projects, RequestPage, SessionHead, SessionPage, Sessions } from "./pages";
import { Icon, Link, Loading, Notice, SearchBox } from "./ui";
import "./themes.css";
import "./styles.css";

type Route =
  | { page: "home" }
  | { page: "install" }
  | { page: "live" }
  | { page: "project"; name: string }
  | { page: "session"; id: number }
  | { page: "request"; id: number }
  | { page: "compare"; a: number; b: number }
  | { page: "unknown" };

function parse(path: string): Route {
  if (path === "/") return { page: "home" };
  if (path === "/install") return { page: "install" };
  if (path === "/live") return { page: "live" };
  const one = /^\/(session|request)\/(\d+)$/.exec(path);
  if (one) return { page: one[1] as "session" | "request", id: Number(one[2]) };
  const two = /^\/compare\/(\d+)\/(\d+)$/.exec(path);
  if (two) return { page: "compare", a: Number(two[1]), b: Number(two[2]) };
  const project = /^\/project\/([^/]+)$/.exec(path);
  try {
    if (project) return { page: "project", name: decodeURIComponent(project[1]!) };
  } catch {} // a stray % in a typed address
  return { page: "unknown" };
}

const connectionText = { connecting: "Connecting", live: "Live", offline: "Not connected" };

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
          <Suspense fallback={<Loading />}>
            <Shell place={place} query={query} onQuery={setQuery} connection={connection} />
          </Suspense>
        </div>
      </ViewTransition>
    </Shown>
  );
}

function Shell(props: { place: Place; query: string; onQuery: (q: string) => void; connection: keyof typeof connectionText }) {
  const { place, query, onQuery, connection } = props;
  const route = parse(place.path);
  const about = route.page === "request" ? route.id : route.page === "compare" ? route.b : undefined;
  const aboutPath = about ? `/api/exchanges/${about}` : null;
  // All at once: each useApi waits for its answer before the next one asks.
  for (const path of ["/api/sessions", "/api/info", aboutPath]) if (path) ask(path);
  const { data: all, error } = useApi<Session[]>("/api/sessions");
  const { data: info } = useApi<Info>("/api/info");
  const { data: matches } = useApi<Session[]>(query ? `/api/sessions?q=${encodeURIComponent(query)}` : null);
  const { data: exchange } = useApi<Exchange>(aboutPath);
  useArrival(place);

  const sessionId = route.page === "session" ? route.id : exchange?.session_id;
  const session = all?.find((s) => s.id === sessionId);

  // A page is about one project. Only the list to choose from, at /, names them all.
  const projects = [...new Set(all?.map((s) => s.project))];
  const page = route.page === "home" && projects.length === 1 ? "project" : route.page;
  const project = route.page === "project" ? route.name : page === "project" ? projects[0] : session?.project;
  const own = all?.filter((s) => s.project === project) ?? [];
  const listed = query ? matches?.filter((s) => s.project === project) : own;
  const inProject = page === "project" || page === "session" || page === "request" || page === "compare";
  const single = page === "project" && own.length === 1 ? own[0] : undefined; // a project of one session is that session
  const open = route.page === "session" ? session : single;

  let content;
  if (route.page === "unknown") content = <Notice title="There is no such page" />;
  else if (route.page === "install") content = <InstallPage info={info} />;
  else if (route.page === "request") content = <RequestPage id={route.id} />;
  else if (route.page === "compare") content = <ComparePage a={route.a} b={route.b} />;
  else if (!all) content = <Notice title={error.message} />;
  else if (all.length === 0) content = <InstallPage info={info} first />;
  else if (route.page === "live") content = <LivePage key={query} query={query} connection={connection} lastAt={all[0]!.last_at} />;
  else if (page === "home") content = <Projects sessions={(query && matches) || all} query={query} />;
  else if (single) content = <SessionPage key={`${single.id} ${query}`} session={single} query={query} />;
  else if (project && own.length > 0 && page === "project") content = <ProjectPage key={`${project} ${query}`} project={project} sessions={own} query={query} />;
  else if (session) content = <SessionPage key={`${session.id} ${query}`} session={session} query={query} />;
  else
    content = (
      <Notice title={page === "project" ? `Nothing is recorded for project “${project}”` : "This session is no longer in the history"}>
        <Link to="/" className="go back">
          <Icon name="chevron" />
          All projects
        </Link>
      </Notice>
    );

  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          <img src="/icon.svg" alt="" width="20" height="20" />
          argon
        </Link>
        <div className="bar">
          <nav aria-label="Breadcrumb">
            {project && (page === "project" ? <span aria-current="page">{project}</span> : <Link to={projectPath(project)}>{project}</Link>)}
            {session && (
              <>
                {route.page === "session" ? <span aria-current="page">{session.title}</span> : <Link to={`/session/${session.id}`}>{session.title}</Link>}
                {route.page === "request" && <span aria-current="page">#{route.id}</span>}
                {route.page === "compare" && <span aria-current="page">#{route.a} and #{route.b}</span>}
              </>
            )}
          </nav>
          {open && <SessionHead key={open.id} session={open} />}
          {info?.install && (route.page === "home" || route.page === "install") && (
            <Link to="/install" className="top-link" aria-current={route.page === "install" ? "page" : undefined}>
              Install the CLI
            </Link>
          )}
          {all && all.length > 0 && (
            <Link to="/live" className="top-link" aria-current={route.page === "live" ? "page" : undefined}>
              Live
            </Link>
          )}
          <SearchBox value={query} onChange={onQuery} />
          <LookMenu />
          <span className={`connection ${connection}`} role="status" aria-label={connectionText[connection]} title={connectionText[connection]}>
            {connection !== "live" && connectionText[connection]}
          </span>
        </div>
      </header>
      <main className="layout" data-page={page}>
        {all && all.length > 0 && inProject && (
          <nav className="sidebar" aria-label="Sessions">
            {project && own.length > 0 && <h2>{project}</h2>}
            {query && listed && <p className="matches">{plural(listed.length, "session")} with a match</p>}
            {project && listed && <Sessions project={project} all={own} listed={listed} current={single?.id ?? (page === "project" ? "all" : session?.id)} />}
          </nav>
        )}
        <div className="content">{content}</div>
      </main>
    </>
  );
}

takeToken();
followLinks();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
