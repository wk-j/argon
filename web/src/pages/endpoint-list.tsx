import { Face, Fold, Row, type Tone, TrendBars } from "@wk-j/helium";
import { useContext, useState } from "react";
import { Safe } from "../components/text";
import type { Endpoint } from "../lib/api";
import { byResource, type Counts, inWords, nameOf, sum, worst } from "../lib/endpoints";
import { count, tones } from "../lib/format";
import { Shown } from "../lib/hooks";

/** The worst result in each part of the time, as the server numbers them. */
const levels: Tone[] = ["soft", "pass", "quiet", "fail"];

/** How the requests of a row went. */
const Cells = ({ counts }: { counts: Counts }) => (
  <span className="cells">
    <TrendBars of={counts.trend.map((level) => levels[level]!)} />
    <span>{count(counts.total)}</span>
    <b className="toned" data-tone="fail">{counts.failed > 0 && count(counts.failed)}</b>
  </span>
);

/** With this many endpoints or fewer, all of them are in view and there is nothing to filter. */
export const few = 20;

interface EndpointListProps {
  list: Endpoint[];
  picked?: Endpoint;
  /** What their names must contain. */
  wanted: string;
  /** What was searched for everywhere is in them, so none is folded away. */
  searching: boolean;
}

/** Everything a session or project sent requests to, a resource at a time. */
export function EndpointList({ list, picked, wanted, searching }: EndpointListProps) {
  const { path } = useContext(Shown);
  const [choices, setChoices] = useState<Record<string, boolean>>({});
  const shown = list.filter((e) => nameOf(e).toLowerCase().includes(wanted));
  const openAtFirst = searching || !!wanted || list.length <= few;
  const all = sum(list);

  const row = (e: Endpoint, inside: boolean) => (
    <Row
      key={nameOf(e)}
      to={`?endpoint=${encodeURIComponent(nameOf(e))}`}
      current={e === picked}
      title={inWords(nameOf(e), e)}
      face={inside ? undefined : <Face name={e.resource} tone={tones[worst(e)]} size={22} />}
      name={
        <code className="endpoint">
          <b>{e.method}</b>
          <span>
            <bdi>
              <Safe text={e.route} />
            </bdi>
          </span>
        </code>
      }
      side={<Cells counts={e} />}
    />
  );
  return (
    <>
      {list.length > 1 && <Row to={`${path}?view=endpoints`} current={!picked} title={inWords("All endpoints", all)} name="All endpoints" side={<Cells counts={all} />} />}
      {byResource(shown).map(({ name, endpoints, counts }) => {
        if (endpoints.length === 1) return row(endpoints[0]!, false);
        return (
          <Fold
            key={name}
            title={inWords(`${name}, ${endpoints.length} endpoints`, counts)}
            face={<Face name={name} tone={tones[worst(counts)]} size={22} />}
            name={
              <code>
                <Safe text={name} />
              </code>
            }
            side={<Cells counts={counts} />}
            open={choices[name] ?? (openAtFirst || (!!picked && endpoints.includes(picked)))}
            onToggle={(open) => setChoices({ ...choices, [name]: open })}
          >
            <ul>{endpoints.map((e) => row(e, true))}</ul>
          </Fold>
        );
      })}
      {shown.length === 0 && <li className="none">No endpoint matches</li>}
    </>
  );
}
