export function restorePrependOffset(
  previousOffset: number,
  previousContentHeight: number,
  nextContentHeight: number,
): number {
  return previousOffset + Math.max(0, nextContentHeight - previousContentHeight);
}
