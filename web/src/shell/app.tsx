import { ArrowLink, Brand, Cast, Helium, LiveStatus, Loading, LookMenu, Notice, Shell, View, Views } from "@wk-j/helium";
import { Suspense, useMemo, useState, ViewTransition } from "react";
import type { Exchange, Info, Session } from "../lib/api";
import { projectPath } from "../lib/format";
import { namesOf, usedBy } from "../lib/history";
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
import { LiveTitle, PauseButton } from "./live-title";
import { parse, viewOf, views } from "./route";
import { SearchBox } from "./search-box";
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
          <Notice title="You cannot use this Argon">
            <p>It answered: {denied.message}.</p>
          </Notice>
        )}
      </main>
    );
  return (
    <Shown value={place}>
      <Helium>
        {/* A page fades in over the one before it. New requests appear on it without that. */}
        <ViewTransition default={arriving ? "auto" : "none"}>
          <div className="app">
            <Suspense fallback={<Loading />}>
              <Page place={place} pending={pending} query={query} onQuery={setQuery} connection={connection} />
            </Suspense>
          </div>
        </ViewTransition>
      </Helium>
    </Shown>
  );
}

interface PageProps {
  place: Place;
  /** Another page is loading. */
  pending: boolean;
  query: string;
  onQuery: (q: string) => void;
  connection: Connection;
}

/** The page that the address asks for, and what stands around it. */
function Page({ place, pending, query, onQuery, connection }: PageProps) {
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
  const [pausedAt, setPausedAt] = useState<number>(); // of the Live page

  const sessionId = route.page === "session" ? route.id : exchange?.session_id;
  const session = all?.find((s) => s.id === sessionId);

  // A page is about one project. Only the list to choose from, at /, names them all.
  const projects = [...new Set(all?.map((s) => s.project))];
  const page = route.page === "home" && projects.length === 1 ? "project" : route.page;
  const project = route.page === "project" ? route.name : page === "project" ? projects[0] : session?.project;
  const own = useMemo(() => all?.filter((s) => s.project === project) ?? [], [all, project]);
  const cast = useMemo(() => namesOf(own), [own]);
  const inProject = page === "project" || page === "session" || about !== undefined;
  const single = page === "project" && own.length === 1 ? own[0] : undefined; // a project of one session is that session
  const open = route.page === "session" ? session : single;
  // What was searched for is a list of requests, so it is shown as one.
  const view = query ? "endpoints" : viewOf(place.search, page === "project");
  const week = weekOf(place.search);
  const viewed = project !== undefined && own.length > 0 && (open !== undefined || page === "project");
  const live = route.page === "live" && all !== undefined && all.length > 0;
  const install = info?.install && route.page === "home" && <ArrowLink to="/install">Install the CLI</ArrowLink>;
  const weekly = viewed && (view === "report" || view === "gaps");

  let content;
  if (route.page === "unknown") content = <Notice title="There is no such page" />;
  else if (route.page === "install") content = <InstallPage info={info} />;
  else if (route.page === "request") content = <RequestPage id={route.id} />;
  else if (route.page === "turn") content = <TurnPage key={route.id} id={route.id} />;
  else if (route.page === "compare") content = <ComparePage a={route.a} b={route.b} />;
  else if (!all) content = <Notice title={error.message} />;
  else if (all.length === 0) content = <InstallPage info={info} first />;
  else if (live) content = <LivePage key={query} query={query} sessions={all} connection={connection} pausedAt={pausedAt} onPause={setPausedAt} />;
  else if (page === "home") content = <Projects all={all} shown={(query && matches) || all} query={query} install={install} />;
  else if (viewed) {
    const about = open ? [open] : own;
    const key = `${open?.id ?? project} ${query}`;
    if (view === "story") content = <StoryPage key={key} project={project} session={open} used={usedBy(about)} />;
    else if (view === "timeline") content = <TimelinePage key={`${key} ${place.search}`} project={project} session={open} />;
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
    <Cast names={cast}>
      <Shell
        brand={<Brand to="/" name="Argon" icon={<img src="/icon.svg" alt="" width="20" height="20" />} />}
        status={
          // Its dot says whether this page is told of new requests.
          <LiveStatus to="/live" state={connection} current={route.page === "live"} title="The requests of all projects, as they happen">
            {connection === "offline" ? "Not connected" : "Live"}
          </LiveStatus>
        }
        title={viewed ? (open?.title ?? "All sessions") : live ? <LiveTitle sessions={all} pausedAt={pausedAt} /> : undefined}
        up={
          viewed
            ? open && !single && <ArrowLink to={projectPath(open.project)} back>{open.project}</ArrowLink>
            : session && <ArrowLink to={`/session/${session.id}`} back>{session.title}</ArrowLink>
        }
        search={<SearchBox value={query} onChange={onQuery} />}
        tools={
          <>
            {live && <PauseButton pausedAt={pausedAt} onPause={setPausedAt} />}
            <LookMenu />
          </>
        }
        views={
          viewed &&
          (query ? (
            <p className="matching">Requests that match “{query}”</p>
          ) : (
            <Views label="Views">
              {views.map(
                ([key, label], i) =>
                  (key !== "report" || page === "project") && (
                    <View key={key} to={i ? `${place.path}?view=${key}` : place.path} current={key === view || (key === "report" && view === "gaps")}>
                      {label}
                    </View>
                  ),
              )}
            </Views>
          ))
        }
        actions={
          viewed && (
            <>
              {weekly && <WeekPicker path={place.path} week={view === "report" ? week : undefined} since={Math.min(...own.map((s) => s.started_at))} />}
              {page === "project" && install}
              {open && <SessionMenu key={open.id} session={open} />}
            </>
          )
        }
        sidebar={
          live ? (
            <div /> // the names of the projects stand there
          ) : (
            inProject && project !== undefined && own.length > 0 && (
              <SessionList project={project} all={own} matches={query ? matches?.filter((s) => s.project === project) : undefined} current={single?.id ?? (page === "project" ? "all" : session?.id)} />
            )
          )
        }
        sidebarBelow={page === "project"}
        busy={pending}
      >
        {content}
      </Shell>
    </Cast>
  );
}
