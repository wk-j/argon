import { useState } from "react";
import { Icon } from "./ui";

// The first of each is what applies when nothing was chosen. Themes are in themes.css; public/theme.js applies the choice on load.
const looks = {
  theme: ["argon", "paper", "slate", "moss", "plum", "contrast"],
  mode: ["auto", "light", "dark"],
};

function Choice({ kind, label }: { kind: keyof typeof looks; label: string }) {
  const [chosen, setChosen] = useState(document.documentElement.dataset[kind] || looks[kind][0]);
  const choose = (value: string) => {
    document.documentElement.dataset[kind] = value;
    localStorage.setItem(`argon-${kind}`, value);
    setChosen(value);
  };
  return (
    <div className={kind === "mode" ? "segments" : "themes"} role="radiogroup" aria-label={label}>
      {looks[kind].map((value) => (
        <label key={value}>
          <input type="radio" name={kind} checked={value === chosen} onChange={() => choose(value)} />
          {kind === "theme" && <span className="swatch" data-theme={value} />}
          {value}
        </label>
      ))}
    </div>
  );
}

/** The button for the theme, and for light or dark. */
export function LookMenu() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="icon-button" title="Theme" aria-label="Theme" popoverTarget="look">
        <Icon name="theme" />
      </button>
      <div id="look" popover="auto" onToggle={(event) => setOpen(event.newState === "open")}>
        {open && (
          <>
            <Choice kind="mode" label="Light or dark" />
            <Choice kind="theme" label="Theme" />
          </>
        )}
      </div>
    </>
  );
}
