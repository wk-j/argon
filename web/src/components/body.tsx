import { Button, Pair, Well } from "@wk-j/helium";
import { useState } from "react";
import { type Body, type Headers, request } from "../lib/api";
import { bytes, tones } from "../lib/format";
import { useExchange } from "../lib/hooks";
import { Safe, SafeCode } from "./text";
import "./body.css";

export function HeaderList({ headers }: { headers: Headers }) {
  return (
    <div className="headers">
      {headers.map(([name, value], i) => (
        <div key={i}>
          {name}: <Safe text={value} />
        </div>
      ))}
    </div>
  );
}

/** Puts short objects and arrays of indented JSON on one line. */
function compact(text: string) {
  if (!/^[[{]/.test(text)) return text;
  const lines: string[] = [];
  const indent = (line: string) => line.search(/\S/);
  for (const line of text.split("\n")) {
    lines.push(line);
    const end = /^\s*([\]}],?)$/.exec(line)?.[1];
    if (!end) continue;
    let at = lines.length - 2;
    while (at > 0 && indent(lines[at]!) > indent(line)) at--;
    const start = lines[at];
    if (start === undefined || !/[[{]$/.test(start)) continue;
    const gap = end[0] === "}" ? " " : "";
    const one = `${start}${gap}${lines
      .slice(at + 1, -1)
      .map((l) => l.trim())
      .join(" ")}${gap}${end}`;
    if (one.length - indent(one) <= 64) lines.splice(at, lines.length, one);
  }
  return lines.join("\n");
}

/** A body as it was sent or came back. What the server does not show at first can be asked for. */
export function BodyText({ body, empty }: { body: Body; empty?: string }) {
  const [full, setFull] = useState<{ hash: string; text: string }>();
  const [error, setError] = useState("");
  if (!body.hash) return empty && <p className="empty-body">{empty}</p>;
  const showFull = full?.hash === body.hash;
  return (
    <>
      <pre>
        <SafeCode text={showFull ? full.text : compact(body.text)} />
      </pre>
      {body.cut && !showFull && (
        <div className="body-cut">
          The start of {bytes(body.size)}.
          <Button
            onClick={() =>
              request(`/api/bodies/${body.hash}`)
                .then((r) => r.text())
                .then((text) => setFull({ hash: body.hash, text }), (e: Error) => setError(e.message))
            }
          >
            Show all of it
          </Button>
          {error}
        </div>
      )}
    </>
  );
}

/** What was sent and what came back, side by side. */
export function Proof({ id }: { id: number }) {
  const { data: e } = useExchange(id);
  if (!e || (!e.request_body.hash && !e.response_body.hash)) return null;
  return (
    <div className="proof">
      <Pair>
        {e.request_body.hash && (
          <Well title="Sent">
            <BodyText body={e.request_body} />
          </Well>
        )}
        {e.response_body.hash && (
          <Well title="Answered" tone={e.outcome === "passed" ? undefined : tones[e.outcome]}>
            <BodyText body={e.response_body} />
          </Well>
        )}
      </Pair>
    </div>
  );
}
