import { ArrowLink, Face, Fold, Folds, ListAndPage, More, Notice, SearchField, Segments, Tag } from "@wk-j/helium";
import { startTransition, useContext, useState, useTransition } from "react";
import { CopyForAgent } from "../components/copy";
import { ExchangeDetails } from "../components/exchange";
import { Failure } from "../components/notice";
import { Safe } from "../components/text";
import { listForAgent } from "../lib/agent";
import type { Endpoint, Exchange, Session, Tally } from "../lib/api";
import { nameOf, problems } from "../lib/endpoints";
import { count, dateTime, duration, result, slow, tally, target, tones } from "../lib/format";
import { pageSize, scopeOf } from "../lib/history";
import { navigate, Shown, useApi, useNow, useSearch } from "../lib/hooks";
import { capital } from "../lib/words";
import { EndpointList, few } from "./endpoint-list";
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
  const { path } = useContext(Shown);
  const name = useSearch().get("endpoint");
  const [text, setText] = useState("");
  const wanted = text.trim().toLowerCase();
  const picked = endpoints?.length === 1 ? endpoints[0] : endpoints?.find((e) => nameOf(e) === name);
  if (!endpoints) return <Failure error={error} />;
  if (endpoints.length === 0) return <Notice title={scope.query ? `Nothing here matches “${scope.query}”` : "No requests here"} />;
  return (
    <ListAndPage
      label="Endpoints"
      tools={
        <div className="endpoint-tools">
          {endpoints.length > few && <SearchField label="Filter endpoints" placeholder={`Filter ${count(endpoints.length)} endpoints`} value={text} onChange={setText} />}
          <span className="cells" aria-hidden="true">
            <span />
            <span>Requests</span>
            <span>{endpoints.some((e) => e.failed > 0) && "Failed"}</span>
          </span>
        </div>
      }
      // Each time it is another list: a match must not stay folded away.
      list={<EndpointList key={wanted} list={endpoints} picked={picked} wanted={wanted} searching={scope.query !== ""} />}
      picked={picked !== undefined}
      back={endpoints.length > 1 && <ArrowLink to={`${path}?view=endpoints`} back>All {endpoints.length} endpoints</ArrowLink>}
    >
      <Requests key={picked && nameOf(picked)} scope={scope} endpoint={picked} counts={picked ?? tally(endpoints)} />
    </ListAndPage>
  );
}

interface RequestsProps {
  scope: Scope;
  /** The endpoint they went to, or undefined for all of them. */
  endpoint?: Endpoint;
  counts: Tally;
}

/** The requests to one endpoint, or to all, newest first. */
function Requests({ scope, endpoint, counts }: RequestsProps) {
  const wanted = useSearch().get("result");
  // Start with what went wrong, unless one page shows everything anyway.
  // Decided once, so the list does not change under the reader.
  const [start] = useState(() => (endpoint || counts.total > pageSize ? problems.find(([key]) => counts[key])?.[0] : undefined) ?? "all");
  const results = [...problems, ["passed", "Passed"] as const].filter(([key]) => counts[key]);
  const chosen = wanted === "all" ? wanted : (results.find(([key]) => key === wanted)?.[0] ?? start);
  return (
    <>
      <header className="requests-head">
        {endpoint && (
          <h2>
            <code>
              {endpoint.method} <Safe text={endpoint.route} />
            </code>
          </h2>
        )}
        {results.length > 1 && (
          <Segments
            label="Which requests"
            value={chosen}
            onChange={(result) => navigate(`?${new URLSearchParams({ ...(endpoint && { endpoint: nameOf(endpoint) }), result })}`)}
            choices={[...results.map(([value, label]) => ({ value, label, count: counts[value] })), { value: "all", label: "All", count: counts.total }]}
          />
        )}
        {!!endpoint?.last_failed_at && endpoint.passed_since > 0 && <span title={`Last failed ${dateTime(endpoint.last_failed_at)}`}>{count(endpoint.passed_since)} passed since</span>}
        {/* What was searched for is only ever shown as a list. */}
        {endpoint && !scope.query && <ArrowLink to={`?${new URLSearchParams({ view: "timeline", endpoint: nameOf(endpoint) })}`}>Timeline</ArrowLink>}
        <CopyForAgent text={listForAgent({ project: scope.project, session: scope.session?.title, endpoint, failed: chosen === "failed" })} />
      </header>
      <Steps key={chosen} scope={scope} endpoint={endpoint} outcome={chosen} />
    </>
  );
}

const maxShown = 10_000; // the server gives no more

/** The requests with one outcome, or "all". More of them load as the end comes near. */
function Steps({ scope, endpoint, outcome }: { scope: Scope; endpoint?: Endpoint; outcome: string }) {
  const [pages, setPages] = useState(1);
  const [loading, load] = useTransition();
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
    <div>
      <Folds label="Requests">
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
      </Folds>
      {list.more &&
        (list.exchanges.length < maxShown ? (
          <More auto busy={loading} onMore={() => load(() => setPages(Math.ceil(list.exchanges.length / pageSize) + 1))}>
            Show more
          </More>
        ) : (
          <More>The newest {count(maxShown)} are shown. Choose an endpoint or search to find older ones.</More>
        ))}
    </div>
  );
}

/** How long a request that is still being sent has taken. */
function Elapsed({ since }: { since: number }) {
  return <span>{duration(Math.max(0, useNow(1000) - since))}</span>;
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
  const [open, setOpen] = useState(openAtFirst);
  return (
    <Fold
      open={open}
      onToggle={(open) => startTransition(() => setOpen(open))} // it stays as it is until what is in it has loaded
      face={<Face name={e.resource} tone={tones[e.outcome]} />}
      name={capital(e.why)}
      sub={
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
      }
      side={result(e)}
      tone={tones[e.outcome]}
    >
      <ExchangeDetails id={e.id} />
    </Fold>
  );
}
