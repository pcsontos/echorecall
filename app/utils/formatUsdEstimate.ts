const usd = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
})

/**
 * A USD estimate the way the v2 screens show it (Paper: `$0.0013`): always `$` and a
 * decimal point regardless of UI language, sub-cent amounts with up to 4 decimals.
 */
export function formatUsdEstimate(amount: number): string {
  return usd.format(amount)
}
