/** Orders by UTF-16 code units, so the order is the same on every machine and in every locale. */
export function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
