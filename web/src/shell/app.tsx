import { Suspense, useMemo, useState, ViewTransition } from "react";
import { CastContext, castOf, Creatures } from "../components/face";
import { SearchBox } from "../components/field";
import { ArrowLink, Link } from "../components/link";
import { Loading, Notice } from "../components/notice";
import type { Exchange, Info, Session } from "../lib/api";
import { plural, projectPath } from "../lib/format";
import { usedBy } from "../lib/history";
import { ask, type Connection, type Place, Shown, useApi, useArrival, useLive, usePlace } from "../lib/hooks";
import { weekOf } from "../lib/week";
import { ComparePage } from "../pages/compare";
import { EndpointsPage } from "../pages/endpoints";
import { GapsPage } from "../pages/gaps";
import { InstallPage } from "../pages/install";
import { LivePage } from "../pages/live";
import { Projects } from "../pages/projects";
import { ReportPage } from "../pages/report";
import { RequestPage } from "../pages/request";
import { StoryPage } from "../pages/story";
import { TimelinePage } from "../pages/timeline";
import { TurnPage } from "../pages/turn";
import { LiveHead } from "./live-head";
import { LookMenu } from "./look-menu";
import { parse, viewOf, views } from "./route";
import { SessionList } from "./session-list";
import { SessionMenu } from "./session-menu";
import { WeekPicker } from "./week-picker";
import "./app.css";

export function App() {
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
    <ArrowLink to="/install">Install the CLI</ArrowLink>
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
        <ArrowLink to="/" back>All projects</ArrowLink>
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
              <ArrowLink to={`/session/${session.id}`} back>
                <span>{session.title}</span>
              </ArrowLink>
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
          <nav className="sidebar list" aria-label="Sessions">
            {project && own.length > 0 && <h2>{project}</h2>}
            {query && listed && <p className="matches">{plural(listed.length, "session")} with a match</p>}
            {project && listed && <SessionList project={project} all={own} listed={listed} current={single?.id ?? (page === "project" ? "all" : session?.id)} />}
          </nav>
        )}
        {live && <div className="margin" />}
        <div className="content">{content}</div>
      </main>
    </CastContext>
  );
}
