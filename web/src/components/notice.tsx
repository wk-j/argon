import type { ReactNode } from "react";
import "./notice.css";

export function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="notice">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** Appears only when loading takes long enough to notice. */
export function Loading() {
  return (
    <p className="loading" role="status">
      Loading…
    </p>
  );
}

export function Failure({ error }: { error: Error }) {
  return <Notice title={error.message === "not found" ? "This is no longer in the history" : error.message} />;
}
