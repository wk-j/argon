import { Faces, Icon, Row, RowGroup, Sidebar } from "@wk-j/helium";
import type { Session } from "../lib/api";
import { inWords } from "../lib/endpoints";
import { lately, plural, projectPath, span, stillOpen, tally } from "../lib/format";
import { facesOf, usedBy } from "../lib/history";
import { useNow } from "../lib/hooks";

interface SessionsProps {
  project: string;
  /** All sessions of the project, latest first. */
  all: Session[];
  /** Those with a match, when something is searched for. */
  matches?: Session[];
  /** The one being read, or "all" for the project as a whole. */
  current?: number | "all";
}

/** The sessions of a project, beside every page about it. */
export function SessionList({ project, all, matches, current }: SessionsProps) {
  const now = useNow(30_000);
  const row = (key: number | "all", to: string, title: string, sessions: Session[], about: string) => {
    const counts = { ...tally(sessions), last_at: Math.max(...sessions.map((s) => s.last_at)) };
    const name = key !== "all" && sessions[0]!.pinned ? <><Icon name="pin" size={12} />{title}</> : title;
    return (
      <Row key={key} to={to} current={key === current} title={inWords(title, counts)} name={name} sub={about} side={stillOpen(sessions) || undefined} tone="fail">
        <Faces of={facesOf(usedBy(sessions))} most={4} />
      </Row>
    );
  };
  const rows = (matches ?? all).map((s) => row(s.id, `/session/${s.id}`, s.title, [s], `${lately(s.last_at, now)} · ${s.total === 1 ? "1 request" : span(s.last_at - s.started_at)}`));
  return (
    <Sidebar label="Sessions" title={project}>
      {all.length > 1 && row("all", projectPath(project), "All sessions", all, plural(all.length, "session"))}
      {matches ? <RowGroup title={`${plural(matches.length, "session")} with a match`}>{rows}</RowGroup> : rows}
    </Sidebar>
  );
}
