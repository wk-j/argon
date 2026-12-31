import { useState } from "react";
import { Segments } from "../components/button";
import { Menu } from "../components/menu";
import "./look-menu.css";

// The first of each is what applies when nothing was chosen. Themes are in themes.css; public/theme.js applies the choice on load.
const looks = {
  theme: ["argon", "paper", "slate", "moss", "plum", "contrast"],
  mode: ["auto", "light", "dark"],
};

/** The choices for one of them, and the one that applies. */
function useLook(kind: keyof typeof looks) {
  const [chosen, setChosen] = useState(document.documentElement.dataset[kind] || looks[kind][0]);
  const choose = (value: string) => {
    document.documentElement.dataset[kind] = value;
    localStorage.setItem(`argon-${kind}`, value);
    setChosen(value);
  };
  return looks[kind].map((value) => ({ value, input: <input type="radio" name={kind} checked={value === chosen} onChange={() => choose(value)} /> }));
}

/** The button for the theme, and for light or dark. */
export function LookMenu() {
  const modes = useLook("mode");
  const themes = useLook("theme");
  return (
    <Menu icon="theme" label="Theme" place="corner">
      <Segments role="radiogroup" aria-label="Light or dark">
        {modes.map(({ value, input }) => (
          <label key={value} className="look">
            {input}
            {value}
          </label>
        ))}
      </Segments>
      <div className="themes" role="radiogroup" aria-label="Theme">
        {themes.map(({ value, input }) => (
          <label key={value} className="look">
            {input}
            <span className="swatch" data-theme={value} />
            {value}
          </label>
        ))}
      </div>
    </Menu>
  );
}
