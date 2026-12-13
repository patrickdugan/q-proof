/** The distance is measured from the outside edge, including the border. */
export function qproofInnerRadius(
  outer: number,
  padding: number,
  border = 0,
): number {
  return Math.max(outer / 2, outer - padding - border);
}
