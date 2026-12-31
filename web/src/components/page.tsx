import type { ReactNode } from "react";
import "./page.css";

/** Buttons beside each other. */
export const Actions = ({ children }: { children: ReactNode }) => <div className="actions">{children}</div>;

/** The head of a page about a request: what it is, and at the right what can be done with it. */
export const PageHead = ({ tools, children }: { tools: ReactNode; children: ReactNode }) => (
  <header className="page-head">
    <div>{children}</div>
    <Actions>{tools}</Actions>
  </header>
);

/** A part of a page. What is known of it besides is at the right of its title. One that folds shows its title at first. */
export function Part({ title, side, folds, children }: { title?: string; side?: string; folds?: boolean; children: ReactNode }) {
  if (folds)
    return (
      <details className="part">
        <summary>{title}</summary>
        {children}
      </details>
    );
  return (
    <section className="part">
      {title && (
        <h2>
          {title}
          {side && <span>{side}</span>}
        </h2>
      )}
      {children}
    </section>
  );
}

/** Two things beside each other, or below each other where there is no room. */
export const Pair = ({ children }: { children: ReactNode }) => <div className="pair">{children}</div>;

/** A list of rows, and beside it what the chosen one opened. */
export const ListAndPage = ({ label, list, children }: { label: string; list: ReactNode; children: ReactNode }) => (
  <div className="list-and-page">
    <nav className="list" aria-label={label}>
      <ul>{list}</ul>
    </nav>
    <article className="opened">{children}</article>
  </div>
);
