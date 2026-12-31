import { type ReactNode, useId, useState } from "react";
import { IconButton } from "./button";
import type { IconName } from "./icon";
import "./menu.css";

interface MenuProps {
  icon: IconName;
  label: string;
  size?: number;
  /** Below its button, or in the corner of the window. */
  place: "below" | "corner";
  children: ReactNode;
}

/** A button, and what it opens. What is in it is there only while it is open. */
export function Menu({ icon, label, size, place, children }: MenuProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton icon={icon} label={label} size={size} popoverTarget={id} />
      <div
        id={id}
        popover="auto"
        className={`menu ${place}`}
        onBeforeToggle={(event) => event.newState === "open" && setOpen(true)}
        onToggle={(event) => event.newState === "closed" && setOpen(false)}
      >
        {open && children}
      </div>
    </>
  );
}
