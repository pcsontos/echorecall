/** A Tempo the way the screens show it (Paper: `1.25×`), with a decimal point in every UI language. */
export function formatTempo(speed: number): string {
  return `${Number(speed.toFixed(2))}×`
}
