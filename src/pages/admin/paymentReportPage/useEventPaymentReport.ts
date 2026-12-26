import { useMemo } from 'react'
import { getEventPaymentReport } from '@/api/payment'
import { useReportRequest } from './useReportRequest'

/** The event's report. Nothing is asked for without an event. */
export const useEventPaymentReport = (eventId: string | undefined) => {
  const ask = useMemo(
    () => (eventId ? (token: string, signal: AbortSignal) => getEventPaymentReport(eventId, token, signal) : undefined),
    [eventId]
  )
  return useReportRequest(ask)
}
