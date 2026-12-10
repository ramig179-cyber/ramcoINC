export const billingCadences = ['weekly', 'biweekly', 'monthly', 'custom'] as const
export const expenseCategories = ['driver_wages', 'helper_wages', 'payroll', 'fuel', 'truck_payment', 'insurance',
  'maintenance', 'truck_rental', 'warehouse_rent', 'software', 'claims', 'other'] as const
export const paymentMethods = ['transfer', 'cheque', 'cash', 'other'] as const
export const expenseScopes = ['general', 'truck', 'route'] as const
export const expenseCadences = ['daily', 'weekly', 'monthly'] as const
export const invoiceActions = ['approve', 'issue', 'cancel'] as const

export function plusDays(date: string, days: number) {
  const day = new Date(date + 'T00:00:00Z')
  day.setUTCDate(day.getUTCDate() + days)
  return day.toISOString().slice(0, 10)
}

export function daysBetween(start: string, end: string) {
  return (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86_400_000
}

export function plusMonths(date: string, months: number, dayOfMonth = Number(date.slice(8, 10))) {
  const position = new Date(date.slice(0, 7) + '-01T00:00:00Z')
  position.setUTCMonth(position.getUTCMonth() + months)
  const days = new Date(Date.UTC(position.getUTCFullYear(), position.getUTCMonth() + 1, 0)).getUTCDate()
  position.setUTCDate(Math.min(days, dayOfMonth))
  return position.toISOString().slice(0, 10)
}

export function billingPeriod(start: string, cadence: typeof billingCadences[number], interval: number, anchor: string) {
  const length = { weekly: 7, biweekly: 14, custom: interval }
  const next = cadence === 'monthly' ? plusMonths(start, 1, Number(anchor.slice(8, 10))) : plusDays(start, length[cadence])
  return { start, end: plusDays(next, -1), next }
}

export function ratioRound(value: number, numerator: number, denominator: number) {
  const scaled = BigInt(value) * BigInt(numerator)
  const divisor = BigInt(denominator)
  const rounded = (scaled + divisor / 2n) / divisor
  return Number(rounded)
}
