import { Actions, Block, ButtonLink, Face, Facts, Lead, Link, ListAndPage, Part, Pill, Problem, Row, Well } from "@wk-j/helium";
import { Fragment } from "react";
import { BodyText, HeaderList } from "../components/body";
import { CheckSummary } from "../components/checks";
import { CopyForAgent } from "../components/copy";
import { Failure } from "../components/notice";
import { RequestLine, Safe } from "../components/text";
import { forAgent } from "../lib/agent";
import type { Exchange } from "../lib/api";
import { bytes, dateTime, duration, result, tones } from "../lib/format";
import { pageSize } from "../lib/history";
import { useApi, useExchange } from "../lib/hooks";
import { comparePath, neighbour, turned } from "../lib/tries";
import { capital } from "../lib/words";

/** One request: what was sent, what came back, and the others of its session beside it. */
export function RequestPage({ id }: { id: number }) {
  const { data: e, error } = useExchange(id);
  const { data: siblings } = useApi<{ exchanges: Exchange[] }>(e ? `/api/exchanges?session=${e.session_id}&limit=${pageSize}` : null);
  if (!e) return <Failure error={error} />;
  const other = neighbour(e);
  const failed = e.checks.filter((c) => !c.passed).length;
  return (
    <ListAndPage
      label="Requests in this session"
      picked
      list={siblings?.exchanges.map((x) => (
        <Row
          key={x.id}
          to={`/request/${x.id}`}
          current={x.id === id}
          face={<Face name={x.resource} tone={tones[x.outcome]} />}
          name={capital(x.why)}
          sub={<RequestLine of={x} />}
          side={result(x)}
          tone={tones[x.outcome]}
        />
      ))}
    >
      <Fragment key={id}>
        <Lead title={capital(e.why)} actions={<CopyForAgent text={forAgent(e)} />}>
          {[`#${e.id}`, dateTime(e.created_at), e.state !== "blocked" && duration(e.duration_ms), e.env, e.agent, e.machine].map((fact, i) => fact && <span key={i}>{fact}</span>)}
        </Lead>
        <Facts>
          <Pill tone={tones[e.outcome]}>{result(e, true)}</Pill>
          <RequestLine of={e} full />
        </Facts>
        {e.error && <Problem tone={tones[e.outcome]}>{e.error}</Problem>}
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
        {e.checks.length > 0 && (
          <Part title="Checks" side={failed && e.checks.length > 1 ? `${failed} of ${e.checks.length} failed` : undefined}>
            <Block>
              <CheckSummary checks={e.checks} open />
            </Block>
          </Part>
        )}
        <Part title="Request" side={e.request_body.hash ? bytes(e.request_body.size) : undefined}>
          <Well>
            <HeaderList headers={e.request_headers ?? []} />
            <BodyText body={e.request_body} empty="No body" />
          </Well>
        </Part>
        {e.status !== undefined && (
          <Part title="Response" side={bytes(e.response_body.size)}>
            <Well>
              <HeaderList headers={e.response_headers ?? []} />
              <BodyText body={e.response_body} empty="Empty body" />
            </Well>
          </Part>
        )}
        {e.hurl && (
          <Part title="As a Hurl file" folds>
            <Well>
              <pre>
                <Safe text={e.hurl} />
              </pre>
            </Well>
          </Part>
        )}
        {(other || turned(e)) && (
          <Actions>
            {turned(e) && <ButtonLink to={`/turn/${id}`}>Where it turned</ButtonLink>}
            {other && (
              <ButtonLink to={comparePath(e, other)}>
                Compare with {other.id > e.id ? "the next try" : "the try before"}, {result(other)}
              </ButtonLink>
            )}
          </Actions>
        )}
      </Fragment>
    </ListAndPage>
  );
}
