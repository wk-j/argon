import { type ReactNode, startTransition, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Check, type Comparison, type Detail, type Endpoint, type Exchange, type Info, type Line, request, type Session, type Tally, type Try, type Used } from "./api";
import { Face, Faces } from "./creatures";
import { Endpoints, inWords, nameOf, problems } from "./endpoints";
import { bytes, count, dateTime, duration, forAgent, lately, listForAgent, plural, projectPath, result, span, stillOpen, tally, target, tones } from "./format";
import { navigate, Shown, useApi, useNow, useSearch } from "./hooks";
import { BodyText, Checks, CopyButton, HeaderList, Icon, Link, Notice, Pill, ResultPill, Safe } from "./ui";

interface SessionsProps {
  project: string;
  /** All sessions of the project, latest first. */
  all: Session[];
  /** Those to list. */
  listed: Session[];
  /** The one being read, or "all" for the project as a whole. */
  current?: number | "all";
}

/** What the sessions sent requests to, each once. */
export function usedBy(sessions: Session[]): Used[] {
  const all = new Map<string, Used>();
  for (const s of [...sessions].sort((a, b) => a.id - b.id)) for (const r of s.resources) if (r.open || !all.has(r.name)) all.set(r.name, r);
  return [...all.values()];
}

export function Sessions({ project, all, listed, current }: SessionsProps) {
  const now = useNow(30_000);
  const list = useRef<HTMLUListElement>(null);
  // The chosen row is the title of the page, so it must be in view when the page opens.
  useLayoutEffect(() => {
    // Nothing may be returned: scrollIntoView gives a promise in Chrome, which React would call as the effect's cleanup.
    list.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const row = (key: number | "all", to: string, title: string, sessions: Session[], about: string) => {
    const counts = { ...tally(sessions), last_at: Math.max(...sessions.map((s) => s.last_at)) };
    return (
      <li key={key}>
        <Link to={to} className="row" aria-current={key === current ? "page" : undefined} title={inWords(title, counts)}>
          <span className="row-title">
            {key !== "all" && sessions[0]!.pinned && <Icon name="pin" size={12} />}
            {title}
          </span>
          <span className="row-side fail">{stillOpen(sessions)}</span>
          <span className="row-sub">{about}</span>
          <Faces project={project} of={usedBy(sessions)} most={4} />
        </Link>
      </li>
    );
  };
  return (
    <ul ref={list}>
      {all.length > 1 && row("all", projectPath(project), "All sessions", all, plural(all.length, "session"))}
      {listed.map((s) => row(s.id, `/session/${s.id}`, s.title, [s], `${lately(s.last_at, now)}  ·  ${s.total === 1 ? "1 request" : span(s.last_at - s.started_at)}`))}
    </ul>
  );
}

/** The projects to choose from. Nothing of what is in them is shown here. */
export function Projects({ sessions, query, install }: { sessions: Session[]; query: string; install: ReactNode }) {
  const now = useNow(30_000);
  const projects = new Map<string, Session[]>(); // latest used first, as the sessions are
  for (const s of sessions) {
    const list = projects.get(s.project);
    if (list) list.push(s);
    else projects.set(s.project, [s]);
  }
  if (projects.size === 0) return <Notice title={`Nothing matches “${query}”`} />;
  return (
    <nav className="projects" aria-label="Projects">
      <header>
        <h1>Projects</h1>
        {install}
      </header>
      <ul>
        {[...projects].map(([name, list]) => {
          const all = { ...tally(list), last_at: list[0]!.last_at };
          const words = inWords(`${name}, ${plural(list.length, "session")}`, all);
          const open = stillOpen(list);
          return (
            <li key={name}>
              <Link to={projectPath(name)} className="project" aria-label={words} title={words}>
                <strong>{name}</strong>
                {open && <strong className="fail">{open}</strong>}
                <span>
                  {lately(all.last_at, now)}
                  {"  ·  "}
                  {plural(all.total, "request")}
                </span>
                <Faces project={name} of={usedBy(list)} most={5} size={30} />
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
    <section className="install">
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

/** What is known of the open session, and what can be done with it. */
export function SessionMenu({ session }: { session: Session }) {
  const [actionError, setActionError] = useState("");
  const act = (path: string, init: RequestInit) => {
    setActionError("");
    return request(path, init).catch((e: Error) => {
      setActionError(e.message);
      throw e;
    });
  };
  const facts = [
    ["Sent by", [session.agent, session.machine].filter(Boolean).join(" on ")],
    ["To", session.envs.join(", ")],
    ["From", dateTime(session.started_at)],
    ["Until", dateTime(session.last_at)],
    ["Requests", count(session.total)],
    ...problems.filter(([key]) => session[key]).map(([key, label]) => [label, count(session[key])]),
  ];
  return (
    <>
      <button type="button" className="icon-button" title="About this session" aria-label="About this session" popoverTarget="about">
        <Icon name="more" size={16} />
      </button>
      <div id="about" popover="auto">
        <dl>
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p>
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
        </p>
        {actionError && (
          <p className="error" role="alert">
            {actionError}
          </p>
        )}
      </div>
    </>
  );
}

/** Which requests a page is about: those of one session, or of a whole project. */
interface Scope {
  project: string;
  session?: Session;
  envs: string[];
  query: string;
}

const scopeQuery = ({ project, session, query }: Scope): Record<string, string> => ({ project, ...(session && { session: String(session.id) }), q: query });

/** The endpoints of a session or project, and the requests to the chosen one. */
export function EndpointsPage(scope: Scope) {
  const { data: endpoints, error } = useApi<Endpoint[]>(`/api/endpoints?${new URLSearchParams(scopeQuery(scope))}`);
  const name = useSearch().get("endpoint");
  const picked = endpoints?.length === 1 ? endpoints[0] : endpoints?.find((e) => nameOf(e) === name);
  if (!endpoints) return <Failure error={error} />;
  if (endpoints.length === 0) return <Notice title={scope.query ? `Nothing here matches “${scope.query}”` : "No requests here"} />;
  return (
    <div className="by-endpoint" data-picked={picked ? "" : undefined}>
      <Endpoints project={scope.project} list={endpoints} picked={picked} searching={scope.query !== ""} />
      <Requests key={picked && nameOf(picked)} scope={scope} endpoint={picked} counts={picked ?? tally(endpoints)} among={endpoints.length} />
    </div>
  );
}

interface RequestsProps {
  scope: Scope;
  /** The endpoint they went to, or undefined for all of them. */
  endpoint?: Endpoint;
  counts: Tally;
  /** How many endpoints there are. */
  among: number;
}

/** The requests to one endpoint, or to all, newest first. */
function Requests({ scope, endpoint, counts, among }: RequestsProps) {
  const { path } = useContext(Shown);
  const wanted = useSearch().get("result");
  // Start with what went wrong, unless one page shows everything anyway.
  // Decided once, so the list does not change under the reader.
  const [start] = useState(() => (endpoint || counts.total > pageSize ? problems.find(([key]) => counts[key])?.[0] : undefined) ?? "all");
  const results = [...problems, ["passed", "Passed"] as const].filter(([key]) => counts[key]);
  const chosen = wanted === "all" ? wanted : (results.find(([key]) => key === wanted)?.[0] ?? start);
  const to = (key: string) => `?${new URLSearchParams({ ...(endpoint && { endpoint: nameOf(endpoint) }), result: key })}`;
  return (
    <section className="opened">
      {endpoint && (
        // Beside the list, the chosen row says this.
        <header className="alone-head">
          {among > 1 && (
            <Link to={`${path}?view=endpoints`} className="go back">
              <Icon name="chevron" />
              All {among} endpoints
            </Link>
          )}
          <h2>
            <code>
              {endpoint.method} <Safe text={endpoint.route} />
            </code>
          </h2>
        </header>
      )}
      {problems.some(([key]) => counts[key]) && (
        <div className="results">
          {results.length > 1 && (
            <div className="segments">
              {[...results, ["all", "All"] as const].map(([key, label]) => (
                <Link key={key} to={to(key)} className="button" aria-current={key === chosen ? "true" : undefined}>
                  {label} {count(key === "all" ? counts.total : counts[key])}
                </Link>
              ))}
            </div>
          )}
          {!!endpoint?.last_failed_at && endpoint.passed_since > 0 && (
            <span title={`Last failed ${dateTime(endpoint.last_failed_at)}`}>{count(endpoint.passed_since)} passed since</span>
          )}
          <CopyButton
            text={listForAgent({ project: scope.project, session: scope.session?.title, endpoint, failed: chosen === "failed" })}
            title="Copy for agent"
          >
            <Icon name="copy" />
          </CopyButton>
        </div>
      )}
      <Steps key={chosen} scope={scope} endpoint={endpoint} outcome={chosen} />
    </section>
  );
}

/** The requests with one outcome, or "all". More of them load as the end comes near. */
function Steps({ scope, endpoint, outcome }: { scope: Scope; endpoint?: Endpoint; outcome: string }) {
  const [pages, setPages] = useState(1);
  const filter = new URLSearchParams({ ...scopeQuery(scope), limit: String(pages * pageSize) });
  if (endpoint) {
    filter.set("method", endpoint.method);
    filter.set("route", endpoint.route);
  }
  if (outcome !== "all") filter.set("outcome", outcome);
  const { data: list, error } = useApi<{ exchanges: Exchange[]; more: boolean }>(`/api/exchanges?${filter}`);
  const [first] = useState(list?.exchanges[0]?.id); // stays open while new ones arrive above it
  if (!list) return <Failure error={error} />;
  return (
    <>
      <ol className="steps-list">
        {list.exchanges.map((e, i) => (
          <Step
            key={e.id}
            exchange={e}
            openAtFirst={e.id === first}
            showEnv={scope.envs.length > 1}
            showSession={!scope.session && e.session_id !== list.exchanges[i - 1]?.session_id}
            route={endpoint?.route}
          />
        ))}
      </ol>
      {list.more &&
        (list.exchanges.length < maxShown ? (
          <More
            key={list.exchanges.length}
            onSeen={() => startTransition(() => setPages(Math.ceil(list.exchanges.length / pageSize) + 1))}
          >
            Loading more…
          </More>
        ) : (
          <p className="more">The newest {count(maxShown)} are shown. Choose an endpoint or search to find older ones.</p>
        ))}
    </>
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

/** From this many milliseconds on, how long a request took is worth a word in the list. */
const slow = 1000;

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
  return (
    <li className="step">
      <button type="button" className="step-head" aria-expanded={open} onClick={() => startTransition(() => setChoice(!open))}>
        <Face project={e.project} resource={e.resource} outcome={e.outcome} size={28} />
        <span className="step-main">
          <strong>{e.why}</strong>
          <span className="step-sub">
            {target(e.url) !== route && (
              <code>
                {!route && `${e.method} `}
                <Safe text={target(e.url)} />
              </code>
            )}
            <time>{dateTime(e.created_at)}</time>
            {e.outcome === "sending" ? <Elapsed since={e.created_at} /> : e.duration_ms >= slow && <span>{duration(e.duration_ms)}</span>}
            {showEnv && <span className="tag">{e.env}</span>}
            {e.redirect_from && <span>after redirect</span>}
            {e.replay_of && <span>repeats #{e.replay_of}</span>}
            {showSession && <span>in {e.session}</span>}
          </span>
        </span>
        <strong className={`step-result ${tones[e.outcome]}`}>{result(e)}</strong>
      </button>
      {open && <StepBody id={e.id} />}
    </li>
  );
}

/** Failed checks in full, and the rest as a count that opens. */
function CheckSummary({ checks, open }: { checks: Check[]; open?: boolean }) {
  if (checks.length === 0) return null;
  const failed = checks.filter((c) => !c.passed);
  const passed = checks.filter((c) => c.passed);
  const captured = passed.filter((c) => c.kind === "capture").length;
  const asserted = passed.length - captured;
  return (
    <div className="checks">
      {failed.length > 0 && <Checks checks={failed} marked />}
      {passed.length === 1 ? (
        <Checks checks={passed} marked />
      ) : (
        passed.length > 1 && (
          <details open={open}>
            <summary>
              <Icon name="pass" />
              {[asserted && `${plural(asserted, failed.length ? "other check" : "check")} passed`, captured && `${plural(captured, "value")} captured`].filter(Boolean).join(", ")}
              <Icon name="chevron" />
            </summary>
            <Checks checks={passed} />
          </details>
        )
      )}
    </div>
  );
}

export function StepBody({ id }: { id: number }) {
  const { data: e, error } = useApi<Detail>(`/api/exchanges/${id}`);
  if (!e) return <Failure error={error} />;
  const other = neighbour(e);
  return (
    <div className="step-body">
      <div className="block">
        {e.error && <p className={`error ${tones[e.outcome]}`}>{e.error}</p>}
        <CheckSummary checks={e.checks} />
        {e.request_body.hash && (
          <div className="well">
            <h3>Sent</h3>
            <BodyText body={e.request_body} />
          </div>
        )}
        {e.response_body.hash && (
          <div className="well">
            <h3>Received</h3>
            <BodyText body={e.response_body} />
          </div>
        )}
        <div className="step-links">
          <span>
            #{e.id}
            {e.state !== "blocked" && e.outcome !== "sending" && `, ${duration(e.duration_ms)}`}
          </span>
          {turned(e) ? (
            <Link to={`/turn/${e.id}`} className="go">
              Turning point
              <Icon name="chevron" />
            </Link>
          ) : (
            other && (
              <Link to={comparePath(e, other)} className="go">
                Compare with #{other.id}
                <Icon name="chevron" />
              </Link>
            )
          )}
          <Link to={`/request/${e.id}`} className="go">
            Details
            <Icon name="chevron" />
          </Link>
        </div>
      </div>
    </div>
  );
}

/** Whether what it asks was answered as expected at one time, and not at another. */
const turned = (e: Detail) => e.tries.some((t) => t.outcome === "passed") && e.tries.some((t) => t.outcome !== "passed");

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
  if (!e) return <Failure error={error} />;
  const other = neighbour(e);
  const failed = e.checks.filter((c) => !c.passed).length;
  return (
    <div className="with-list">
      <nav className="requests" aria-label="Requests in this session">
        <ul>
          {siblings?.exchanges.map((x) => (
            <li key={x.id}>
              <Link to={`/request/${x.id}`} className="row with-mark" aria-current={x.id === id ? "page" : undefined}>
                <Face project={x.project} resource={x.resource} outcome={x.outcome} size={28} />
                <span className="row-title">{x.why}</span>
                <strong className={`row-side ${tones[x.outcome]}`}>{result(x)}</strong>
                <code className="row-sub">
                  {x.method} <Safe text={target(x.url)} />
                </code>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <article className="opened" key={id}>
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
            <CopyButton text={forAgent(e)} title="Copy for agent">
              <Icon name="copy" />
            </CopyButton>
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
          <Part title="Checks" side={failed && e.checks.length > 1 ? `${failed} of ${e.checks.length} failed` : undefined}>
            <div className="block">
              <CheckSummary checks={e.checks} open />
            </div>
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
        {(other || turned(e)) && (
          <footer className="part actions">
            {turned(e) && (
              <Link className="button" to={`/turn/${id}`}>
                Where it turned
              </Link>
            )}
            {other && (
              <Link className="button" to={comparePath(e, other)}>
                Compare with {other.id > e.id ? "the next try" : "the try before"}, {result(other)}
              </Link>
            )}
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

/** What differs. What is the same in both is folded, and what neither has is left out. */
function Diff({ lines, title }: { lines: Line[]; title: string }) {
  if (lines.length === 0) return null;
  if (!changed(lines))
    return (
      <details className="part">
        <summary>{title}, same in both</summary>
        <pre className="well">{lines.map((l) => l.text).join("\n")}</pre>
      </details>
    );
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
    <Part title={title}>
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
  if (!data) return <Failure error={error} />;
  const fixed = data.a.outcome === "failed" && data.b.outcome === "passed";
  const broke = data.a.outcome === "passed" && data.b.outcome === "failed";
  return (
    <div className="with-list">
      <nav className="requests" aria-label="Every try of this request">
        <ul>
          {detail?.tries.map((t) => {
            const shown = t.id === a || t.id === b;
            return (
              <li key={t.id}>
                <Link to={t.id === b ? `/request/${b}` : comparePath(t, { id: b })} className="row with-mark" aria-current={shown ? "true" : undefined}>
                  <Face project={data.b.project} resource={data.b.resource} outcome={t.outcome} size={28} />
                  <span className="row-title">#{t.id}</span>
                  <strong className={`row-side ${tones[t.outcome]}`}>{result(t)}</strong>
                  <span className="row-sub">{dateTime(t.created_at)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <article className="opened">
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
            <CopyButton text={`Compare argon requests #${a} and #${b}. Run: argon diff ${a} ${b}`} title="Copy for agent">
              <Icon name="copy" />
            </CopyButton>
          </div>
        </header>
        <section className="part pair">
          {[data.a, data.b].map((e) => (
            <div key={e.id}>
              <h2 className="compare-head">
                <Link to={`/request/${e.id}`}>#{e.id}</Link>
                <span>{duration(e.duration_ms)}</span>
                <ResultPill exchange={e} />
              </h2>
              {e.error && <p className={`error ${tones[e.outcome]}`}>{e.error}</p>}
              <div className="block">
                <CheckSummary checks={e.checks} />
              </div>
            </div>
          ))}
        </section>
        <Diff title="Request body" lines={data.request} />
        <Diff title="Response headers" lines={data.headers} />
        <Diff title="Response body" lines={data.response} />
      </article>
    </div>
  );
}
