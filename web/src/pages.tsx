import { type ReactNode, useEffect, useRef, useState } from "react";
import { type Comparison, type Detail, type Endpoint, type Exchange, type Info, type Line, request, type Session, type Tally, type Try } from "./api";
import { type Counts, Endpoints, nameOf, problems, sum } from "./endpoints";
import { ago, bytes, count, dateTime, duration, forAgent, listForAgent, plural, projectPath, result, summary, tally, target, tones } from "./format";
import { navigate, useApi, useNow, useSearch } from "./hooks";
import { BodyText, Checks, CopyButton, HeaderList, Icon, Link, Loading, Mark, Notice, Pill, ResultPill, Safe } from "./ui";

interface SessionsProps {
  project: string;
  /** All sessions of the project, latest first. */
  all: Session[];
  /** Those to list. */
  listed: Session[];
  /** The one being read, or "all" for the project as a whole. */
  current?: number | "all";
}

export function Sessions({ project, all, listed, current }: SessionsProps) {
  const now = useNow(30_000);
  const whole = summary(tally(all));
  return (
    <ul>
      {all[0] && (
        <li>
          <Link to={projectPath(project)} className="row" aria-current={current === "all" ? "page" : undefined}>
            <span className="row-title">All sessions</span>
            <span className="row-side">{ago(all[0].last_at, now)}</span>
            <span className={`row-sub ${whole.tone ?? ""}`}>{whole.text}</span>
          </Link>
        </li>
      )}
      {listed.map((s) => {
        const { text, tone } = summary(s);
        return (
          <li key={s.id}>
            <Link to={`/session/${s.id}`} className="row" aria-current={s.id === current ? "page" : undefined}>
              <span className="row-title">
                {s.pinned && <Icon name="pin" size={12} />}
                {s.title}
              </span>
              <span className="row-side">{ago(s.last_at, now)}</span>
              <span className={`row-sub ${tone ?? ""}`}>{text}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The projects to choose from. Nothing of what is in them is shown here. */
export function Projects({ sessions, query }: { sessions?: Session[]; query: string }) {
  const now = useNow(30_000);
  if (!sessions) return <section className="panel"><Loading /></section>;
  const projects = new Map<string, Session[]>(); // latest used first, as the sessions are
  for (const s of sessions) {
    const list = projects.get(s.project);
    if (list) list.push(s);
    else projects.set(s.project, [s]);
  }
  if (projects.size === 0) return <section className="panel"><Notice title={`Nothing matches “${query}”`} /></section>;
  return (
    <nav className="panel projects" aria-label="Projects">
      <header className="list-head">
        <h2>Projects</h2>
        {query && <span>{count(projects.size)} with a match</span>}
      </header>
      <div className="project-row titles" aria-hidden="true">
        <span>Project</span>
        <span>Sessions</span>
        <span>Requests</span>
        <span>Failed</span>
        <span>Last used</span>
      </div>
      <ul>
        {[...projects].map(([name, list]) => {
          const all = tally(list);
          return (
            <li key={name}>
              <Link
                to={projectPath(name)}
                className="project-row"
                aria-label={`${name}, ${plural(list.length, "session")}, ${plural(all.total, "request")}, ${count(all.failed)} failed`}
              >
                <strong>{name}</strong>
                <span>{count(list.length)}</span>
                <span>{count(all.total)}</span>
                {all.failed ? <strong className="fail">{count(all.failed)}</strong> : <span>–</span>}
                <span>{ago(list[0]!.last_at, now)}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function Command({ children }: { children: string }) {
  return (
    <div className="command">
      <pre className="well">{children}</pre>
      <CopyButton text={children}>Copy</CopyButton>
    </div>
  );
}

const sample = `argon send GET http://localhost:8080/health \\
  --session "first look" --why "is the API up?" --expect 200`;

/** How to get the CLI from this server and give it to agents. */
export function InstallPage({ info, first }: { info?: Info; first?: boolean }) {
  return (
    <section className="panel">
      <Notice title={first ? "No requests yet" : "Install the argon CLI"}>
        <p>{first ? "Requests appear here as your coding agents send them." : "Coding agents send requests with it, and they appear here."}</p>
        {info?.install && (
          <>
            <h3>On each machine where an agent works</h3>
            <Command>{info.install}</Command>
          </>
        )}
        <h3>Teach your agents to use it, once</h3>
        <Command>argon skill setup</Command>
        <h3>Send one yourself, in a project that has an argon.toml</h3>
        <Command>{sample}</Command>
        {info?.install && (
          <>
            <h3>Later, get the version this server has</h3>
            <Command>argon update</Command>
            <p>
              The server has argon {info.version}
              {info.user && ` and knows you as ${info.user}`}.
            </p>
          </>
        )}
      </Notice>
    </section>
  );
}

function Failure({ error }: { error: Error }) {
  return <Notice title={error.message === "not found" ? "This is no longer in the history" : error.message} />;
}

const pageSize = 100;
const maxShown = 10_000; // the server gives no more

const Results = ({ of }: { of: Tally }) => (
  <>
    {of.passed > 0 && <Pill tone="pass">{count(of.passed)} passed</Pill>}
    {of.failed > 0 && <Pill tone="fail">{count(of.failed)} failed</Pill>}
    {of.no_response > 0 && <Pill tone="quiet">{count(of.no_response)} no response</Pill>}
    {of.blocked > 0 && <Pill tone="blocked">{count(of.blocked)} blocked</Pill>}
  </>
);

/** One project: what all its sessions sent requests to. */
export function ProjectPage({ project, sessions, query }: { project: string; sessions: Session[]; query: string }) {
  const all = tally(sessions);
  const envs = [...new Set(sessions.flatMap((s) => s.envs))].sort();
  return (
    <div className="session">
      <header className="panel page-head">
        <div>
          <h1>{project}</h1>
          <p>
            {[envs.join(", "), plural(sessions.length, "session"), plural(all.total, "request"), `last used ${dateTime(sessions[0]!.last_at)}`]
              .filter(Boolean)
              .join("  ·  ")}
          </p>
        </div>
        <div className="actions">
          <Results of={all} />
        </div>
      </header>
      <Breakdown project={project} envs={envs} query={query} />
    </div>
  );
}

export function SessionPage({ session, query }: { session: Session; query: string }) {
  const [actionError, setActionError] = useState("");
  const act = (path: string, init: RequestInit) => {
    setActionError("");
    return request(path, init).catch((e: Error) => {
      setActionError(e.message);
      throw e;
    });
  };
  return (
    <div className="session">
      <header className="panel page-head">
        <div>
          <h1>{session.title}</h1>
          <p>
            {[
              session.agent,
              session.machine,
              session.envs.join(", "),
              `started ${dateTime(session.started_at)}`,
              `${plural(session.total, "request")} in ${duration(session.last_at - session.started_at)}`,
            ]
              .filter(Boolean)
              .join("  ·  ")}
          </p>
        </div>
        <div className="actions">
          <Results of={session} />
          <button
            type="button"
            aria-pressed={session.pinned}
            title="Pinned sessions are never deleted by age"
            onClick={() =>
              void act(`/api/sessions/${session.id}/pin`, { method: "POST", body: JSON.stringify({ pinned: !session.pinned }) }).catch(
                () => {},
              )
            }
          >
            {session.pinned ? "Unpin" : "Pin"}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!confirm(`Delete “${session.title}” and its ${plural(session.total, "request")}? This cannot be undone.`)) return;
              act(`/api/sessions/${session.id}`, { method: "DELETE" }).then(
                () => navigate(projectPath(session.project)),
                () => {},
              );
            }}
          >
            Delete
          </button>
        </div>
        {actionError && (
          <p className="error" role="alert">
            {actionError}
          </p>
        )}
      </header>
      <Breakdown project={session.project} session={session} envs={session.envs} query={query} />
    </div>
  );
}

/** Which requests a page is about: those of one session, or of a whole project. */
interface Scope {
  project: string;
  session?: Session;
  envs: string[];
  query: string;
}

const scopeQuery = ({ project, session, query }: Scope): Record<string, string> =>
  session ? { session: String(session.id), q: query } : { project, q: query };

/** The endpoints of a session or project, and the requests to the chosen one. */
function Breakdown(scope: Scope) {
  const { data: endpoints, error } = useApi<Endpoint[]>(`/api/endpoints?${new URLSearchParams(scopeQuery(scope))}`);
  const name = useSearch().get("endpoint");
  const picked = endpoints?.find((e) => nameOf(e) === name);
  if (!endpoints || endpoints.length === 0)
    return (
      <section className="panel">
        {error ? (
          <Failure error={error} />
        ) : !endpoints ? (
          <Loading />
        ) : (
          <Notice title={scope.query ? `Nothing here matches “${scope.query}”` : "No requests here"} />
        )}
      </section>
    );
  return (
    <div className="by-endpoint" data-picked={picked ? "" : undefined}>
      <Endpoints list={endpoints} picked={picked} searching={scope.query !== ""} />
      <Requests key={picked && nameOf(picked)} scope={scope} endpoint={picked} counts={picked ?? sum(endpoints)} among={endpoints.length} />
    </div>
  );
}

interface RequestsProps {
  scope: Scope;
  /** The endpoint they went to, or undefined for all of them. */
  endpoint?: Endpoint;
  counts: Counts;
  /** How many endpoints there are. */
  among: number;
}

/** The requests to one endpoint, or to all, newest first. */
function Requests({ scope, endpoint, counts, among }: RequestsProps) {
  const [pages, setPages] = useState(1);
  const wanted = useSearch().get("result");
  // Start with what went wrong, unless one page shows everything anyway.
  // Decided once, so the list does not change under the reader.
  const [start] = useState(() => (endpoint || counts.total > pageSize ? problems.find(([key]) => counts[key])?.[0] : undefined) ?? "all");
  const results = [...problems, ["passed", "Passed"] as const].filter(([key]) => counts[key]);
  const chosen = wanted === "all" ? wanted : (results.find(([key]) => key === wanted)?.[0] ?? start);

  const filter = new URLSearchParams({ ...scopeQuery(scope), limit: String(pages * pageSize) });
  if (endpoint) {
    filter.set("method", endpoint.method);
    filter.set("route", endpoint.route);
  }
  if (chosen !== "all") filter.set("outcome", chosen);
  const { data, error } = useApi<{ exchanges: Exchange[]; more: boolean }>(`/api/exchanges?${filter}`);
  const [shown, setShown] = useState<{ chosen: string; first?: number; exchanges: Exchange[]; more: boolean }>();
  // Keep the list up while more of it loads, and the same request open while new ones arrive.
  if (data && data.exchanges !== shown?.exchanges)
    setShown({ ...data, chosen, first: shown?.chosen === chosen ? shown.first : data.exchanges[0]?.id });
  const list = shown?.chosen === chosen ? shown : undefined;

  const to = (key: string) => `?${new URLSearchParams({ ...(endpoint && { endpoint: nameOf(endpoint) }), result: key })}`;
  return (
    <section className="panel picked">
      <header className="picked-head">
        {endpoint && (
          <Link to={location.pathname} className="back">
            All {among} endpoints
          </Link>
        )}
        <div>
          <h2>
            {endpoint ? (
              <code>
                {endpoint.method} <Safe text={endpoint.route} />
              </code>
            ) : (
              "Every endpoint"
            )}
          </h2>
          <CopyButton text={listForAgent({ project: scope.project, session: scope.session?.title, endpoint, failed: chosen === "failed" })}>
            Copy for agent
          </CopyButton>
        </div>
        <p>
          {!endpoint
            ? `${plural(counts.total, "request")} to ${plural(among, "endpoint")}`
            : endpoint.last_failed_at
              ? `Last failed ${dateTime(endpoint.last_failed_at)}, ${count(endpoint.passed_since)} passed since`
              : `${plural(endpoint.total, "request")}, none failed`}
        </p>
        <div className="segments">
          {[...results, ["all", "All"] as const].map(([key, label]) => (
            <Link
              key={key}
              to={to(key)}
              className="button"
              aria-current={key === chosen ? "true" : undefined}
              onClickCapture={() => setPages(1)}
            >
              {label} {count(key === "all" ? counts.total : counts[key])}
            </Link>
          ))}
          <span>newest first</span>
        </div>
      </header>
      {error && !list ? (
        <Failure error={error} />
      ) : !list ? (
        <Loading />
      ) : (
        <>
          <ol className="story">
            {list.exchanges.map((e) => (
              <Step
                key={e.id}
                exchange={e}
                openAtFirst={e.id === list.first}
                showEnv={scope.envs.length > 1}
                showSession={!scope.session}
                route={endpoint?.route}
              />
            ))}
          </ol>
          {list.more &&
            (list.exchanges.length < maxShown ? (
              <More key={list.exchanges.length} onSeen={() => setPages(Math.ceil(list.exchanges.length / pageSize) + 1)}>
                {count(list.exchanges.length)} shown. More load as you scroll.
              </More>
            ) : (
              <p className="more">The newest {count(maxShown)} are shown. Choose an endpoint or search to find older ones.</p>
            ))}
        </>
      )}
    </section>
  );
}

/** Calls onSeen once, shortly before it scrolls into view. */
function More({ onSeen, children }: { onSeen: () => void; children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  const seen = useRef(onSeen);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        seen.current();
      },
      { rootMargin: "800px" },
    );
    observer.observe(line.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <p className="more" ref={line}>
      {children}
    </p>
  );
}

function Elapsed({ since }: { since: number }) {
  return <>{duration(Math.max(0, useNow(1000) - since))}</>;
}

interface StepProps {
  exchange: Exchange;
  openAtFirst: boolean;
  showEnv: boolean;
  showSession: boolean;
  /** The route all of them share. The URL is then shown only when it says more. */
  route?: string;
}

function Step({ exchange: e, openAtFirst, showEnv, showSession, route }: StepProps) {
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? openAtFirst;
  const captured = e.checks.filter((c) => c.kind === "capture" && c.passed).map((c) => c.expression);
  return (
    <li className="step">
      <button type="button" className="step-head" aria-expanded={open} onClick={() => setChoice(!open)}>
        <Mark outcome={e.outcome} />
        <span className="step-main">
          <strong>{e.why}</strong>
          <span className="step-sub">
            {target(e.url) !== route && (
              <code>
                {!route && `${e.method} `}
                <Safe text={target(e.url)} />
              </code>
            )}
            <span>#{e.id}</span>
            <time>{dateTime(e.created_at)}</time>
            {e.outcome !== "blocked" && <span>{e.outcome === "sending" ? <Elapsed since={e.created_at} /> : duration(e.duration_ms)}</span>}
            {showEnv && <span className="tag">{e.env}</span>}
            {e.redirect_from && <span>after redirect</span>}
            {e.replay_of && <span>repeats #{e.replay_of}</span>}
            {captured.length > 0 && <span className="running">captured {captured.join(", ")}</span>}
            {showSession && <span>in {e.session}</span>}
          </span>
        </span>
        <strong className={`step-result ${tones[e.outcome]}`}>{result(e)}</strong>
      </button>
      {open && <StepBody id={e.id} />}
    </li>
  );
}

function StepBody({ id }: { id: number }) {
  const { data: e, error } = useApi<Detail>(`/api/exchanges/${id}`);
  if (!e) return <div className="step-body">{error ? <Failure error={error} /> : <Loading />}</div>;
  const other = neighbour(e);
  return (
    <div className="step-body">
      {e.error && <p className={`error ${tones[e.outcome]}`}>{e.error}</p>}
      {e.checks.length > 0 && <Checks checks={e.checks} />}
      <div className="pair">
        <div className="well">
          <h3>Sent</h3>
          <BodyText body={e.request_body} empty="No body" />
        </div>
        {e.status !== undefined && (
          <div className="well">
            <h3>Received</h3>
            <BodyText body={e.response_body} empty="Empty body" />
          </div>
        )}
      </div>
      <div className="step-links">
        <Link to={`/request/${e.id}`}>All details of #{e.id}</Link>
        {other && <Link to={comparePath(e, other)}>Compare with #{other.id}</Link>}
      </div>
    </div>
  );
}

/** The try to compare with: the next one after a failure, otherwise the one before. */
function neighbour(e: Detail): Try | undefined {
  const at = e.tries.findIndex((t) => t.id === e.id);
  if (at < 0) return undefined;
  return (e.outcome === "failed" && e.tries[at + 1]) || e.tries[at - 1] || e.tries[at + 1];
}

const comparePath = (a: { id: number }, b: { id: number }) => `/compare/${Math.min(a.id, b.id)}/${Math.max(a.id, b.id)}`;

export function RequestPage({ id }: { id: number }) {
  const { data: e, error } = useApi<Detail>(`/api/exchanges/${id}`);
  const { data: siblings } = useApi<{ exchanges: Exchange[] }>(e ? `/api/exchanges?session=${e.session_id}&limit=${pageSize}` : null);
  if (!e) return <section className="panel">{error ? <Failure error={error} /> : <Loading />}</section>;
  const other = neighbour(e);
  const failed = e.checks.filter((c) => !c.passed).length;
  return (
    <div className="with-list">
      <nav className="panel requests" aria-label="Requests in this session">
        <header className="list-head">
          <h2>Requests</h2>
          <span>newest first</span>
        </header>
        <ul>
          {siblings?.exchanges.map((x) => (
            <li key={x.id}>
              <Link to={`/request/${x.id}`} className="row with-mark" aria-current={x.id === id ? "page" : undefined}>
                <Mark outcome={x.outcome} />
                <span className="row-title">{x.why}</span>
                <strong className={`row-side ${tones[x.outcome]}`}>{result(x)}</strong>
                <code className="row-sub">
                  {x.method} <Safe text={target(x.url)} />
                </code>
                <span className="row-side">{x.outcome === "sending" || x.outcome === "blocked" ? "" : duration(x.duration_ms)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <article className="panel">
        <header className="page-head">
          <div>
            <h1>{e.why}</h1>
            <p className="target">
              <ResultPill exchange={e} />
              <code>
                {e.method} <Safe text={e.url} />
              </code>
            </p>
            <p>
              {[`#${e.id}`, dateTime(e.created_at), e.state === "blocked" ? "" : duration(e.duration_ms), e.env, e.agent, e.machine].filter(Boolean).join("  ·  ")}
            </p>
          </div>
          <div className="actions">
            <CopyButton text={forAgent(e)}>Copy for agent</CopyButton>
          </div>
        </header>
        {(e.error || e.redirect_from || e.replay_of) && (
          <Part>
            {e.error && <p className={`error ${tones[e.outcome]}`}>{e.error}</p>}
            {e.redirect_from && (
              <p>
                Sent after a redirect from <Link to={`/request/${e.redirect_from}`}>#{e.redirect_from}</Link>.
              </p>
            )}
            {e.replay_of && (
              <p>
                Repeats <Link to={`/request/${e.replay_of}`}>#{e.replay_of}</Link>.
              </p>
            )}
          </Part>
        )}
        {e.checks.length > 0 && (
          <Part title="Checks" side={failed ? `${failed} of ${e.checks.length} failed` : `all ${e.checks.length} passed`}>
            <Checks checks={e.checks} />
          </Part>
        )}
        <Part title="Request" side={e.request_body.hash ? bytes(e.request_body.size) : undefined}>
          <div className="well">
            <HeaderList headers={e.request_headers ?? []} />
            <BodyText body={e.request_body} empty="No body" />
          </div>
        </Part>
        {e.status !== undefined && (
          <Part title="Response" side={bytes(e.response_body.size)}>
            <div className="well">
              <HeaderList headers={e.response_headers ?? []} />
              <BodyText body={e.response_body} empty="Empty body" />
            </div>
          </Part>
        )}
        {e.hurl && (
          <details className="part">
            <summary>As a Hurl file</summary>
            <div className="well">
              <pre>
                <Safe text={e.hurl} />
              </pre>
            </div>
          </details>
        )}
        {other && (
          <footer className="page-foot">
            <span>
              {other.id > e.id ? "Sent again after this" : "Sent before this"} as #{other.id}, {result(other)}.
            </span>
            <Link className="button" to={comparePath(e, other)}>
              Compare with #{other.id}
            </Link>
          </footer>
        )}
      </article>
    </div>
  );
}

function Part({ title, side, children }: { title?: string; side?: string; children: ReactNode }) {
  return (
    <section className="part">
      {title && (
        <h2>
          {title}
          {side && <span>{side}</span>}
        </h2>
      )}
      {children}
    </section>
  );
}

const changed = (lines: Line[]) => lines.some((l) => l.op !== " ");

function Diff({ lines, title, empty }: { lines: Line[]; title: string; empty: string }) {
  if (!changed(lines))
    return (
      <Part title={title} side="same in both">
        <div className="well">{lines.length ? <pre>{lines.map((l) => l.text).join("\n")}</pre> : <p className="empty-body">{empty}</p>}</div>
      </Part>
    );
  const count = (op: string) => lines.filter((l) => l.op === op).length;
  const side = (op: "-" | "+") => (
    <div className="well diff">
      {lines
        .filter((l) => l.op === " " || l.op === op)
        .map((l, i) => (
          <div key={i} className={l.op === " " ? "" : op === "-" ? "fail" : "pass"}>
            <span>{l.op === "-" ? "−" : l.op}</span>
            <Safe text={l.text} />
          </div>
        ))}
    </div>
  );
  return (
    <Part title={title} side={`${plural(count("-"), "line")} removed, ${count("+")} added`}>
      <div className="pair">
        {side("-")}
        {side("+")}
      </div>
    </Part>
  );
}

export function ComparePage({ a, b }: { a: number; b: number }) {
  const { data, error } = useApi<Comparison>(`/api/compare/${a}/${b}`);
  const { data: detail } = useApi<Detail>(`/api/exchanges/${b}`);
  if (!data) return <section className="panel">{error ? <Failure error={error} /> : <Loading />}</section>;
  const fixed = data.a.outcome === "failed" && data.b.outcome === "passed";
  const broke = data.a.outcome === "passed" && data.b.outcome === "failed";
  return (
    <div className="with-list">
      <nav className="panel requests" aria-label="Every try of this request">
        <header className="list-head">
          <h2>Every try</h2>
          <span>oldest first</span>
        </header>
        <ul>
          {detail?.tries.map((t) => {
            const shown = t.id === a || t.id === b;
            return (
              <li key={t.id}>
                <Link to={t.id === b ? `/request/${b}` : comparePath(t, { id: b })} className="row with-mark" aria-current={shown ? "true" : undefined}>
                  <Mark outcome={t.outcome} />
                  <span className="row-title">#{t.id}</span>
                  <strong className={`row-side ${tones[t.outcome]}`}>{result(t)}</strong>
                  <span className="row-sub">{t.why}</span>
                  <span className="row-side">{dateTime(t.created_at)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <article className="panel">
        <header className="page-head">
          <div>
            <h1 className="target">
              <code>
                {data.b.method} <Safe text={target(data.b.url)} />
              </code>
              {fixed && <Pill tone="pass">Fixed</Pill>}
              {broke && <Pill tone="fail">Broke</Pill>}
            </h1>
            <p>{data.b.why}</p>
          </div>
          <div className="actions">
            <CopyButton text={`Compare argon requests #${a} and #${b}. Run: argon diff ${a} ${b}`}>Copy for agent</CopyButton>
          </div>
        </header>
        <section className="part pair">
          {[data.a, data.b].map((e) => (
            <div key={e.id}>
              <h2 className="compare-head">
                <Link to={`/request/${e.id}`}>#{e.id}</Link>
                <span>
                  {dateTime(e.created_at)}  ·  {duration(e.duration_ms)}
                </span>
                <ResultPill exchange={e} />
              </h2>
              {e.error && <p className={`error ${tones[e.outcome]}`}>{e.error}</p>}
              <Checks checks={e.checks} />
            </div>
          ))}
        </section>
        <Diff title="Request body" lines={data.request} empty="No body" />
        <Diff title="Response headers" lines={data.headers} empty="No headers" />
        <Diff title="Response body" lines={data.response} empty="No body" />
      </article>
    </div>
  );
}
