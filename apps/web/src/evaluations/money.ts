/** The model is priced in dollars; the screen shows rupees at the API's rate. */
export function rupees(usd: string, perUsd: string) {
  const amount = Number(usd) * Number(perUsd)
  const digits = amount !== 0 && amount < 100 ? 2 : 0
  return `₹${amount.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}
