import { classes } from "../lib/classes";
import "./icon.css";

const icons = {
  pass: "M4 8.5l3 3 5.5-7",
  fail: "M4 4l8 8M12 4l-8 8",
  quiet: "M8 4v4.5l3 1.5",
  blocked: "M4 8h8",
  running: "M8 3a5 5 0 1 1-5 5",
  search: "M10.5 10.5L14 14M7 2.5a4.5 4.5 0 1 0 .01 0",
  pin: "M8 14v-4M4 10h8l-1.5-3V3h-5v4z",
  chevron: "M6 4l4 4-4 4",
  copy: "M6 6h7.5v7.5H6zM3 10V2.5h7.5",
  theme: "M8 2.5a5.5 5.5 0 1 0 .01 0",
  more: "M3.5 8h.01M8 8h.01M12.5 8h.01",
  next: "M4 3l7 5-7 5zM13 3v10",
  previous: "M12 3L5 8l7 5zM3 3v10",
  pause: "M5.5 3.5v9M10.5 3.5v9",
  resume: "M5 3l7.5 5L5 13z",
};

export type IconName = keyof typeof icons;

const solid: IconName[] = ["next", "previous"];

export function Icon({ name, size = 14 }: { name: IconName; size?: number }) {
  return (
    <svg className={classes("icon", name === "running" && "spin", solid.includes(name) && "solid")} width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={icons[name]} />
      {name === "theme" && <path d="M8 2.5a5.5 5.5 0 0 1 0 11z" fill="currentColor" />}
    </svg>
  );
}
