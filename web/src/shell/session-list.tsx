import { useLayoutEffect, useRef } from "react";
import { Faces } from "../components/face";
import { Icon } from "../components/icon";
import { Row } from "../components/row";
import type { Session } from "../lib/api";
import { inWords } from "../lib/endpoints";
import { lately, plural, projectPath, span, stillOpen, tally } from "../lib/format";
import { usedBy } from "../lib/history";
import { useNow } from "../lib/hooks";

interface SessionsProps {
  project: string;
  /** All sessions of the project, latest first. */
  all: Session[];
  /** Those to list. */
  listed: Session[];
  /** The one being read, or "all" for the project as a whole. */
  current?: number | "all";
}

/** The sessions of a project, beside every page about it. */
export function SessionList({ project, all, listed, current }: SessionsProps) {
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
      <Row
        key={key}
        to={to}
        current={key === current ? "page" : undefined}
        title={inWords(title, counts)}
        name={
          <>
            {key !== "all" && sessions[0]!.pinned && <Icon name="pin" size={12} />}
            {title}
          </>
        }
        side={stillOpen(sessions)}
        tone="fail"
        sub={about}
      >
        <Faces project={project} of={usedBy(sessions)} most={4} />
      </Row>
    );
  };
  return (
    <ul ref={list}>
      {all.length > 1 && row("all", projectPath(project), "All sessions", all, plural(all.length, "session"))}
      {listed.map((s) => row(s.id, `/session/${s.id}`, s.title, [s], `${lately(s.last_at, now)}  ·  ${s.total === 1 ? "1 request" : span(s.last_at - s.started_at)}`))}
    </ul>
  );
}
