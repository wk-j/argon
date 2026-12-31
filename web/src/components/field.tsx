import { startTransition, useEffect, useRef, useState } from "react";
import { Icon } from "./icon";
import "./field.css";

/** Narrows down a list as one types. */
export const FilterField = ({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (value: string) => void }) => (
  <input type="search" className="field" placeholder={placeholder} aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} />
);

/** Searches everything. It waits for a pause in the typing, and / goes to it from anywhere. */
export function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => startTransition(() => onChange(text.trim())), 200);
    return () => clearTimeout(timer);
  }, [text, onChange]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "/" && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <label className="search" title="Press / to search">
      <Icon name="search" />
      <input ref={input} type="search" placeholder="Search" aria-label="Search path, reason or body" value={text} onChange={(event) => setText(event.target.value)} />
    </label>
  );
}
