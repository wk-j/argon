import { SearchField } from "@wk-j/helium";
import { startTransition, useEffect, useState } from "react";

/** Searches everything. It waits for a pause in the typing, and / goes to it from anywhere. */
export function SearchBox({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => startTransition(() => onChange(text.trim())), 200);
    return () => clearTimeout(timer);
  }, [text, onChange]);
  return <SearchField label="Search path, reason or body" placeholder="Search" value={text} onChange={setText} slash />;
}
