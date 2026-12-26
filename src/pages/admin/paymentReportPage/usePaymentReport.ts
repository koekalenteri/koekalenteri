import { useMemo } from 'react'
import { getPaymentReport } from '@/api/payment'
import { useReportRequest } from './useReportRequest'

/** The club's report of the month (`yyyy-MM`). Nothing is asked for until both are chosen. */
export const usePaymentReport = (organizerId: string | undefined, month: string | undefined) => {
  const ask = useMemo(
    () =>
      organizerId && month
        ? (token: string, signal: AbortSignal) => getPaymentReport(organizerId, month, token, signal)
        : undefined,
    [month, organizerId]
  )
  return useReportRequest(ask)
}
