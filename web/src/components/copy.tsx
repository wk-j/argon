import { type ReactNode, useEffect, useState } from "react";
import { Icon } from "./icon";
import "./button.css";

/** Copies text, and says for a moment that it did. */
export function useCopy(text: string) {
  const [state, setState] = useState<"" | "Copied" | "Could not copy">("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => setState(""), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = () =>
    void navigator.clipboard.writeText(text).then(
      () => setState("Copied"),
      () => setState("Could not copy"),
    );
  return [state, copy] as const;
}

/** A title is for a button that shows only an icon. */
export function CopyButton({ text, title, children }: { text: string; title?: string; children: ReactNode }) {
  const [state, copy] = useCopy(text);
  return (
    <button type="button" className={title && "icon-button"} title={title} onClick={copy}>
      <span aria-live="polite">{state || children}</span>
    </button>
  );
}

/** Copies what points an agent at the request, or requests, that are shown. */
export const CopyForAgent = ({ text }: { text: string }) => (
  <CopyButton text={text} title="Copy for agent">
    <Icon name="copy" />
  </CopyButton>
);
