import "./coil.css";

/** A line wound up: the more requests it stands for, the longer it is. */
export function Coil({ of }: { of: number }) {
  const turns = 2 + Math.round(Math.log10(of) * 1.7);
  const height = turns * 5.5 + 13;
  return (
    <svg className="coil" width="22" height={height} aria-hidden="true">
      <rect width="22" height={height} rx="11" />
      {Array.from({ length: turns }, (_, i) => (
        <path key={i} d={`M4 ${i * 5.5 + 10.5}q7-3 14 0`} />
      ))}
    </svg>
  );
}
