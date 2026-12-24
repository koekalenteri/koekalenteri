const PAYMENT_RETURNS = ['failed', 'pending', 'refused', 'verifying'] as const

/**
 * What a payment return came to, as the entry's address carries it in `?payment=`: `verifying` for a
 * payment the provider reported as successful, `refused` for a return that could not be confirmed.
 */
export type PaymentReturn = (typeof PAYMENT_RETURNS)[number]

/** The payment return an address names; undefined for none or an unknown one. */
export const paymentReturnOf = (search: string): PaymentReturn | undefined => {
  const value = new URLSearchParams(search).get('payment')
  return PAYMENT_RETURNS.find((paymentReturn) => paymentReturn === value)
}
