import type { AnchorHTMLAttributes, ReactNode } from "react";
import { Icon } from "./icon";
import "./link.css";

/** A link inside the app. followLinks() acts on it. */
export function Link({ to, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...rest} href={to} />;
}

/** A link that stands alone: words and an arrow. One that leads back has the arrow in front. */
export function ArrowLink({ to, back, children }: { to: string; back?: boolean; children: ReactNode }) {
  return (
    <Link to={to} className={back ? "go back" : "go"}>
      {back && <Icon name="chevron" />}
      {children}
      {!back && <Icon name="chevron" />}
    </Link>
  );
}
