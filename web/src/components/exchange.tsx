import { duration, tones } from "../lib/format";
import { useExchange } from "../lib/hooks";
import { comparePath, neighbour, turned } from "../lib/tries";
import { BodyText } from "./body";
import { CheckSummary } from "./checks";
import { ArrowLink } from "./link";
import { Failure } from "./notice";
import { Block, Problem, Well } from "./well";
import "./exchange.css";

/** What a row about a request shows when it is opened. */
export function ExchangeDetails({ id }: { id: number }) {
  const { data: e, error } = useExchange(id);
  if (!e) return <Failure error={error} />;
  const other = neighbour(e);
  return (
    <div className="exchange">
      <Block>
        {e.error && <Problem tone={tones[e.outcome]}>{e.error}</Problem>}
        <CheckSummary checks={e.checks} />
        {e.request_body.hash && (
          <Well title="Sent">
            <BodyText body={e.request_body} />
          </Well>
        )}
        {e.response_body.hash && (
          <Well title="Received">
            <BodyText body={e.response_body} />
          </Well>
        )}
        <div className="exchange-links">
          <span>
            #{e.id}
            {e.state !== "blocked" && e.outcome !== "sending" && `, ${duration(e.duration_ms)}`}
          </span>
          {turned(e) ? (
            <ArrowLink to={`/turn/${e.id}`}>Turning point</ArrowLink>
          ) : (
            other && <ArrowLink to={comparePath(e, other)}>Compare with #{other.id}</ArrowLink>
          )}
          <ArrowLink to={`/request/${e.id}`}>Details</ArrowLink>
        </div>
      </Block>
    </div>
  );
}
