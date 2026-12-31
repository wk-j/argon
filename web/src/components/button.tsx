import type { ButtonHTMLAttributes, HTMLAttributes } from "react";
import { classes } from "../lib/classes";
import { Icon, type IconName } from "./icon";
import "./button.css";

type Rest = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className" | "type">;

/** A button that shows only an icon. Its label is for screen readers and, unless there is another title, for a pointer resting on it. */
export function IconButton({ icon, label, size, ...rest }: { icon: IconName; label: string; size?: number } & Rest) {
  return (
    <button type="button" className="icon-button" aria-label={label} title={label} {...rest}>
      <Icon name={icon} size={size} />
    </button>
  );
}

/** A round button. The large one is the main thing to do on a page, and the lines on it lead there. */
export function Press({ icon, small, ...rest }: { icon: IconName; small?: boolean } & Rest) {
  return (
    <button type="button" className={classes("press", small ? "small" : "large")} {...rest}>
      <Icon name={icon} size={small ? 18 : 32} />
    </button>
  );
}

/** A few choices beside each other. The chosen one says so with aria-current, or is a checked radio button in a label. */
export function Segments(props: Omit<HTMLAttributes<HTMLDivElement>, "className">) {
  return <div className="segments" {...props} />;
}
