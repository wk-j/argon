import { type ReactNode, useState } from "react";
import { type Comparison, type Detail, type Exchange, type Info, type Line, request, type Session, type Try } from "./api";
import { ago, bytes, dateTime, duration, forAgent, pathOf, plural, result, summary, target, time, tones } from "./format";
import { navigate, useApi, useFollow, useNow } from "./hooks";
import { BodyText, Checks, CopyButton, HeaderList, Icon, Link, Loading, Mark, Notice, Pill, ResultPill, Safe } from "./ui";

export function Sessions({ sessions, current }: { sessions: Session[]; current?: number }) {
  const now = useNow(30_000);
  return (
    <ul>
      {sessions.map((s) => {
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
              <span className="row-side">{s.project}</span>
            </Link>
          </li>
        );
      })}
    </ul>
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
const groupKey = "argon-group-by-path";

export function SessionPage({ session, query }: { session: Session; query: string }) {
  const [pages, setPages] = useState(1);
  const path = `/api/exchanges?session=${session.id}&limit=${pages * pageSize}&q=${encodeURIComponent(query)}`;
  const { data, error } = useApi<{ exchanges: Exchange[]; more: boolean }>(path);
  const [shown, setShown] = useState(data);
  if (data && data !== shown) setShown(data); // keep the list up while more of it loads
  const [actionError, setActionError] = useState("");
  const [grouped, setGrouped] = useState(() => localStorage.getItem(groupKey) === "true");
  const list = shown?.exchanges;
  useFollow(list?.[0]?.id);

  // Open what the reader most likely came for: the latest request and recent failures.
  const open = new Set<number>();
  if (list?.[0]) open.add(list[0].id);
  for (const e of list?.filter((e) => e.outcome === "failed").slice(0, 3) ?? []) open.add(e.id);

  const act = (path: string, init: RequestInit) => {
    setActionError("");
    return request(path, init).catch((e: Error) => {
      setActionError(e.message);
      throw e;
    });
  };
  const story = (requests: Exchange[]) => (
    <ol className="story">
      {requests.map((e) => (
        <Step key={e.id} exchange={e} openAtFirst={open.has(e.id)} showEnv={session.envs.length > 1} />
      ))}
    </ol>
  );
  return (
    <section className="panel">
      <header className="page-head">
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
          {session.passed > 0 && <Pill tone="pass">{session.passed} passed</Pill>}
          {session.failed > 0 && <Pill tone="fail">{session.failed} failed</Pill>}
          {session.no_response > 0 && <Pill tone="quiet">{session.no_response} no response</Pill>}
          {session.blocked > 0 && <Pill tone="blocked">{session.blocked} blocked</Pill>}
          <button
            type="button"
            aria-pressed={grouped}
            onClick={() => {
              localStorage.setItem(groupKey, String(!grouped));
              setGrouped(!grouped);
            }}
          >
            Group by path
          </button>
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
                () => navigate("/"),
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
      {error && !list ? (
        <Failure error={error} />
      ) : !list ? (
        <Loading />
      ) : list.length === 0 ? (
        <Notice title={query ? `Nothing here matches “${query}”` : "No requests in this session"} />
      ) : (
        <>
          {shown?.more && (
            <div className="earlier">
              <button type="button" onClick={() => setPages(pages + 1)}>
                Show earlier requests
              </button>
            </div>
          )}
          {grouped
            ? byPath(list.toReversed()).map(([path, requests]) => (
                <PathGroup key={path} path={path} requests={requests}>
                  {story(requests)}
                </PathGroup>
              ))
            : story(list.toReversed())}
        </>
      )}
    </section>
  );
}

/** Requests by path, in the order given. Sorted, so /orders and /orders/7 are neighbours. */
function byPath(requests: Exchange[]) {
  const groups = new Map<string, Exchange[]>();
  for (const e of requests) {
    const path = pathOf(e.url);
    const group = groups.get(path);
    if (group) group.push(e);
    else groups.set(path, [e]);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
}

function PathGroup({ path, requests, children }: { path: string; requests: Exchange[]; children: ReactNode }) {
  const counts = { total: requests.length, passed: 0, failed: 0, no_response: 0, blocked: 0, sending: 0 };
  for (const e of requests) counts[e.outcome]++;
  const { text, tone } = summary(counts);
  return (
    <details className="group" open>
      <summary>
        <Icon name="chevron" />
        <code>
          <Safe text={path} />
        </code>
        <span className={tone}>{text}</span>
      </summary>
      {children}
    </details>
  );
}

function Elapsed({ since }: { since: number }) {
  return <>{duration(Math.max(0, useNow(1000) - since))}</>;
}

function Step({ exchange: e, openAtFirst, showEnv }: { exchange: Exchange; openAtFirst: boolean; showEnv: boolean }) {
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? openAtFirst;
  const captured = e.checks.filter((c) => c.kind === "capture" && c.passed).map((c) => c.expression);
  return (
    <li className="step">
      <button type="button" className="step-head" aria-expanded={open} onClick={() => setChoice(!open)}>
        <time>{time(e.created_at)}</time>
        <Mark outcome={e.outcome} />
        <span className="step-main">
          <strong>{e.why}</strong>
          <span className="step-sub">
            <code>
              {e.method} <Safe text={target(e.url)} />
            </code>
            {showEnv && <span className="tag">{e.env}</span>}
            {e.redirect_from && <span>after redirect</span>}
            {e.replay_of && <span>repeats #{e.replay_of}</span>}
            {captured.length > 0 && <span className="running">captured {captured.join(", ")}</span>}
          </span>
        </span>
        <span className="step-result">
          <strong className={tones[e.outcome]}>{result(e)}</strong>
          <span>{e.outcome === "sending" ? <Elapsed since={e.created_at} /> : e.outcome === "blocked" ? "" : duration(e.duration_ms)}</span>
        </span>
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
