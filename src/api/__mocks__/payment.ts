import type * as payment from '../payment'

export const createPayment = vi.fn<typeof payment.createPayment>()

export const createRefund = vi.fn<typeof payment.createRefund>()

export const getEventPaymentReport = vi.fn<typeof payment.getEventPaymentReport>(async (eventId) => ({
  eventId,
  rows: [],
}))

export const getPaymentReport = vi.fn<typeof payment.getPaymentReport>(async (organizerId, month) => ({
  eventMissing: { payments: 0, refunds: 0 },
  month,
  organizerId,
  rows: [],
}))

export const getSettlementReport = vi.fn<typeof payment.getSettlementReport>()

export const getSettlements = vi.fn<typeof payment.getSettlements>(async () => [])

export const requestSettlementReport = vi.fn<typeof payment.requestSettlementReport>()

export const verifyPayment = vi.fn<typeof payment.verifyPayment>()
