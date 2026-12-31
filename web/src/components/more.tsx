import { type ReactNode, useEffect, useRef } from "react";
import "./more.css";

/** The end of a list that goes on. It calls onSeen once, shortly before it scrolls into view. */
export function More({ onSeen, children }: { onSeen: () => void; children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  const seen = useRef(onSeen);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        observer.disconnect();
        seen.current();
      },
      { rootMargin: "800px" },
    );
    observer.observe(line.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <p className="more" ref={line}>
      {children}
    </p>
  );
}

/** The end of a list, when that is not all there is. */
export const NoMore = ({ children }: { children: ReactNode }) => <p className="more">{children}</p>;
