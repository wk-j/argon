import { useState } from "react";
import { Menu } from "../components/menu";
import { Actions } from "../components/page";
import { Problem } from "../components/well";
import { request, type Session } from "../lib/api";
import { problems } from "../lib/endpoints";
import { count, dateTime, plural, projectPath } from "../lib/format";
import { navigate } from "../lib/hooks";
import "./session-menu.css";

/** What is known of the open session, and what can be done with it. */
export function SessionMenu({ session }: { session: Session }) {
  const [error, setError] = useState("");
  const act = (path: string, init: RequestInit, done?: () => void) => {
    setError("");
    request(path, init).then(done, (e: Error) => setError(e.message));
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
    <Menu icon="more" label="About this session" size={16} place="below">
      <dl className="session-facts">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <Actions>
        <button
          type="button"
          aria-pressed={session.pinned}
          title="Pinned sessions are never deleted by age"
          onClick={() => act(`/api/sessions/${session.id}/pin`, { method: "POST", body: JSON.stringify({ pinned: !session.pinned }) })}
        >
          {session.pinned ? "Unpin" : "Pin"}
        </button>
        <button
          type="button"
          onClick={() => {
            if (!confirm(`Delete “${session.title}” and its ${plural(session.total, "request")}? This cannot be undone.`)) return;
            act(`/api/sessions/${session.id}`, { method: "DELETE" }, () => navigate(projectPath(session.project)));
          }}
        >
          Delete
        </button>
      </Actions>
      {error && <Problem>{error}</Problem>}
    </Menu>
  );
}
