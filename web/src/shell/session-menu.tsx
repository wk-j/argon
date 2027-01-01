import { About, Actions, Button, Dialog, Menu, Problem } from "@wk-j/helium";
import { useState } from "react";
import { request, type Session } from "../lib/api";
import { problems } from "../lib/endpoints";
import { count, dateTime, plural, projectPath } from "../lib/format";
import { navigate } from "../lib/hooks";

/** What is known of the open session, and what can be done with it. */
export function SessionMenu({ session }: { session: Session }) {
  const [asks, setAsks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const act = (path: string, init: RequestInit, done?: () => void) => {
    setError("");
    setBusy(true);
    request(path, init)
      .then(done, (e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };
  const close = () => {
    setAsks(false);
    setError("");
  };
  return (
    <>
      <Menu label="About this session" width={320}>
        <div className="session-menu">
          <About
            facts={[
              ["Sent by", [session.agent, session.machine].filter(Boolean).join(" on ")],
              ["To", session.envs.join(", ")],
              ["From", dateTime(session.started_at)],
              ["Until", dateTime(session.last_at)],
              ["Requests", count(session.total)],
              ...problems.filter(([key]) => session[key]).map(([key, label]) => [label, count(session[key])] as const),
            ]}
          />
          <Actions>
            <Button pressed={session.pinned} busy={busy} title="Pinned sessions are never deleted by age" onClick={() => act(`/api/sessions/${session.id}/pin`, { method: "POST", body: JSON.stringify({ pinned: !session.pinned }) })}>
              {session.pinned ? "Unpin" : "Pin"}
            </Button>
            <Button kind="danger" onClick={() => setAsks(true)}>
              Delete
            </Button>
          </Actions>
          {error && <Problem>{error}</Problem>}
        </div>
      </Menu>
      <Dialog
        open={asks}
        onClose={close}
        onSubmit={() => act(`/api/sessions/${session.id}`, { method: "DELETE" }, () => navigate(projectPath(session.project)))}
        title={`Delete “${session.title}”?`}
        foot={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button kind="danger" type="submit" busy={busy}>
              Delete
            </Button>
          </>
        }
      >
        <p>
          {session.total === 1 ? "Its request goes" : `Its ${plural(session.total, "request")} go`} with it. <strong>This cannot be undone.</strong>
        </p>
        {error && <Problem>{error}</Problem>}
      </Dialog>
    </>
  );
}
