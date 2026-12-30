import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Exchange, type Info, type Session, takeToken } from "./api";
import { projectPath } from "./format";
import { navigate, useApi, useLive, usePath, Version } from "./hooks";
import { ComparePage, InstallPage, ProjectPage, Projects, RequestPage, SessionPage, Sessions } from "./pages";
import { Link, Loading, Notice, SearchBox } from "./ui";
import "./tokens.css";
import "./styles.css";

type Route =
  | { page: "home" }
  | { page: "install" }
  | { page: "project"; name: string }
  | { page: "session"; id: number }
  | { page: "request"; id: number }
  | { page: "compare"; a: number; b: number }
  | { page: "unknown" };

function parse(path: string): Route {
  if (path === "/") return { page: "home" };
  if (path === "/install") return { page: "install" };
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
  const { version, connection, denied } = useLive();
  const [query, setQuery] = useState("");
  const route = parse(usePath());
  if (denied)
    return (
      <main className="alone panel">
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
    <Version value={version}>
      <Shell route={route} query={query} onQuery={setQuery} connection={connection} />
    </Version>
  );
}

function Shell(props: { route: Route; query: string; onQuery: (q: string) => void; connection: keyof typeof connectionText }) {
  const { route, query, onQuery, connection } = props;
  const { data: all, error } = useApi<Session[]>("/api/sessions");
  const { data: info } = useApi<Info>("/api/info");
  const { data: matches } = useApi<Session[]>(query ? `/api/sessions?q=${encodeURIComponent(query)}` : null);
  const about = route.page === "request" ? route.id : route.page === "compare" ? route.b : undefined;
  const { data: exchange } = useApi<Exchange>(about ? `/api/exchanges/${about}` : null);

  const sessionId = route.page === "session" ? route.id : exchange?.session_id;
  const session = all?.find((s) => s.id === sessionId);

  // A page is about one project. Only the list to choose from, at /, names them all.
  const projects = [...new Set(all?.map((s) => s.project))].sort((a, b) => a.localeCompare(b));
  const page = route.page === "home" && projects.length === 1 ? "project" : route.page;
  const project = route.page === "project" ? route.name : page === "project" ? projects[0] : session?.project;
  const own = all?.filter((s) => s.project === project) ?? [];
  const listed = query ? matches?.filter((s) => s.project === project) : own;
  const inProject = page === "project" || page === "session" || page === "request" || page === "compare";

  let content;
  if (route.page === "unknown") content = <section className="panel"><Notice title="There is no such page" /></section>;
  else if (route.page === "install") content = <InstallPage info={info} />;
  else if (route.page === "request") content = <RequestPage key={route.id} id={route.id} />;
  else if (route.page === "compare") content = <ComparePage a={route.a} b={route.b} />;
  else if (!all) content = <section className="panel">{error ? <Notice title={error.message} /> : <Loading />}</section>;
  else if (all.length === 0) content = <InstallPage info={info} first />;
  else if (page === "home") content = <Projects sessions={query ? matches : all} query={query} />;
  else if (project && own.length > 0 && page === "project") content = <ProjectPage key={`${project} ${query}`} project={project} sessions={own} query={query} />;
  else if (session) content = <SessionPage key={`${session.id} ${query}`} session={session} query={query} />;
  else
    content = (
      <section className="panel">
        <Notice title={page === "project" ? `Nothing is recorded for project “${project}”` : "This session is no longer in the history"}>
          <Link to="/">All projects</Link>
        </Notice>
      </section>
    );

  return (
    <>
      <header className="top">
        <Link to="/" className="brand">
          <img src="/icon.svg" alt="" width="20" height="20" />
          argon
        </Link>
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
        {info?.install && (
          <Link to="/install" className="install" aria-current={route.page === "install" ? "page" : undefined}>
            Install the CLI
          </Link>
        )}
        <SearchBox value={query} onChange={onQuery} />
        <span className={`connection ${connection}`} role="status">
          {connectionText[connection]}
        </span>
      </header>
      <main className="layout" data-page={page}>
        {all && all.length > 0 && inProject && (
          <nav className="panel sidebar" aria-label="Sessions">
            {projects.length > 1 && project && own.length > 0 && (
              <label className="picker">
                Project
                <select value={project} onChange={(event) => navigate(projectPath(event.target.value))}>
                  {projects.map((name) => (
                    <option key={name}>{name}</option>
                  ))}
                </select>
              </label>
            )}
            <header className="list-head">
              <h2>Sessions</h2>
              {query && listed && <span>{listed.length} match</span>}
            </header>
            {project && listed && <Sessions project={project} all={own} listed={listed} current={page === "project" ? "all" : session?.id} />}
          </nav>
        )}
        <div className="content">{content}</div>
      </main>
    </>
  );
}

takeToken();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
