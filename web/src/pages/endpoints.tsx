import { startTransition, useContext, useState } from "react";
import { Segments } from "../components/button";
import { CopyForAgent } from "../components/copy";
import { ExchangeDetails } from "../components/exchange";
import { Face } from "../components/face";
import { ArrowLink, Link } from "../components/link";
import { More, NoMore } from "../components/more";
import { Failure, Notice } from "../components/notice";
import { Tag } from "../components/pill";
import { Safe, Why } from "../components/text";
import { listForAgent } from "../lib/agent";
import type { Endpoint, Exchange, Session, Tally } from "../lib/api";
import { nameOf, problems } from "../lib/endpoints";
import { count, dateTime, duration, result, slow, tally, target, tones } from "../lib/format";
import { pageSize, scopeOf } from "../lib/history";
import { Shown, useApi, useNow, useSearch } from "../lib/hooks";
import { EndpointList } from "./endpoint-list";
import "./endpoints.css";

/** Which requests a page is about: those of one session, or of a whole project. */
interface Scope {
  project: string;
  session?: Session;
  envs: string[];
  query: string;
}

const queryOf = ({ project, session, query }: Scope) => ({ ...scopeOf(project, session), q: query });

/** The endpoints of a session or project, and the requests to the chosen one. */
export function EndpointsPage(scope: Scope) {
  const { data: endpoints, error } = useApi<Endpoint[]>(`/api/endpoints?${new URLSearchParams(queryOf(scope))}`);
  const name = useSearch().get("endpoint");
  const picked = endpoints?.length === 1 ? endpoints[0] : endpoints?.find((e) => nameOf(e) === name);
  if (!endpoints) return <Failure error={error} />;
  if (endpoints.length === 0) return <Notice title={scope.query ? `Nothing here matches “${scope.query}”` : "No requests here"} />;
  return (
    <div className="by-endpoint" data-picked={picked ? "" : undefined}>
      <EndpointList project={scope.project} list={endpoints} picked={picked} searching={scope.query !== ""} />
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
            <ArrowLink to={`${path}?view=endpoints`} back>
              All {among} endpoints
            </ArrowLink>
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
            <Segments>
              {[...results, ["all", "All"] as const].map(([key, label]) => (
                <Link key={key} to={to(key)} className="button" aria-current={key === chosen ? "true" : undefined}>
                  {label} {count(key === "all" ? counts.total : counts[key])}
                </Link>
              ))}
            </Segments>
          )}
          {!!endpoint?.last_failed_at && endpoint.passed_since > 0 && (
            <span title={`Last failed ${dateTime(endpoint.last_failed_at)}`}>{count(endpoint.passed_since)} passed since</span>
          )}
          <CopyForAgent text={listForAgent({ project: scope.project, session: scope.session?.title, endpoint, failed: chosen === "failed" })} />
        </div>
      )}
      <Steps key={chosen} scope={scope} endpoint={endpoint} outcome={chosen} />
    </section>
  );
}

const maxShown = 10_000; // the server gives no more

/** The requests with one outcome, or "all". More of them load as the end comes near. */
function Steps({ scope, endpoint, outcome }: { scope: Scope; endpoint?: Endpoint; outcome: string }) {
  const [pages, setPages] = useState(1);
  const filter = new URLSearchParams({ ...queryOf(scope), limit: String(pages * pageSize) });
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
          <NoMore>The newest {count(maxShown)} are shown. Choose an endpoint or search to find older ones.</NoMore>
        ))}
    </>
  );
}

/** How long a request that is still being sent has taken. */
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

/** A request in the list, which opens to what was sent and what came back. */
function Step({ exchange: e, openAtFirst, showEnv, showSession, route }: StepProps) {
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? openAtFirst;
  return (
    <li className="step">
      <button type="button" className="step-head" aria-expanded={open} onClick={() => startTransition(() => setChoice(!open))}>
        <Face project={e.project} resource={e.resource} outcome={e.outcome} size={28} />
        <span className="step-main">
          <Why as="strong">{e.why}</Why>
          <span className="step-sub">
            {target(e.url) !== route && (
              <code>
                {!route && `${e.method} `}
                <Safe text={target(e.url)} />
              </code>
            )}
            <time>{dateTime(e.created_at)}</time>
            {e.outcome === "sending" ? <Elapsed since={e.created_at} /> : e.duration_ms >= slow && <span>{duration(e.duration_ms)}</span>}
            {showEnv && <Tag>{e.env}</Tag>}
            {e.redirect_from && <span>after redirect</span>}
            {e.replay_of && <span>repeats #{e.replay_of}</span>}
            {showSession && <span>in {e.session}</span>}
          </span>
        </span>
        <strong className={`step-result ${tones[e.outcome]}`}>{result(e)}</strong>
      </button>
      {open && <ExchangeDetails id={e.id} />}
    </li>
  );
}
