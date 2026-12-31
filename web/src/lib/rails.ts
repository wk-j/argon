
// Lines that lead to the button at the foot of a page go down side by side at its right edge.

/** How far from the right edge of a page that is width wide their middle is. */
export const railFrom = (width: number) => (width >= 900 ? 67 : 26);

/** How far line i of count is from the middle of them, within room. The first is furthest right, so that none cross. */
export const laneOf = (i: number, count: number, room: number) => ((count - 1) / 2 - i) * Math.min(12, room / Math.max(1, count - 1));

/** From x to the right at height y, and at rail down to end. */
export function toRail(x: number, y: number, rail: number, end: number, curve = 22) {
  const turn = Math.min(curve, Math.max(2, rail - x));
  return `M${x} ${y}H${rail - turn}Q${rail} ${y} ${rail} ${y + turn}V${Math.max(y + turn, end)}`;
}
