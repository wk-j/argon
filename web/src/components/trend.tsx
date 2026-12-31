import "./trend.css";

const levels = [
  { tone: "", height: 1 },
  { tone: "pass", height: 6 },
  { tone: "quiet", height: 10 },
  { tone: "fail", height: 14 },
];

/** Results over time. Worse is taller, so colour is not the only sign. */
export function Trend({ parts }: { parts: number[] }) {
  return (
    <svg className="trend" viewBox="0 0 96 14" width="96" height="14" aria-hidden="true">
      {parts.map((part, i) => {
        const { tone, height } = levels[part] ?? levels[0]!;
        return <rect key={i} className={tone} x={i * 4} y={14 - height} width="2.6" height={height} rx={Math.min(1.3, height / 2)} />;
      })}
    </svg>
  );
}
