import type { PaymentReport } from '@/types'
import { useAtomValue } from 'jotai'
import { useCallback, useEffect, useState } from 'react'
import { getPaymentReport } from '@/api/payment'
import { validIdTokenAtom } from '../../state'

interface Answer {
  /** Which request this answers, so a report is never shown under another club or month. */
  request: string
  /** Missing when the request failed. */
  report?: PaymentReport
}

/** The club's report of the month (`yyyy-MM`). Nothing is asked for until both are chosen. */
export const usePaymentReport = (organizerId: string | undefined, month: string | undefined) => {
  const token = useAtomValue(validIdTokenAtom)
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<Answer>()
  const request = organizerId && month ? `${organizerId}|${month}|${attempt}` : undefined

  useEffect(() => {
    if (!organizerId || !month || !request || !token) return

    const abort = new AbortController()
    const settle = (report?: PaymentReport) => {
      if (!abort.signal.aborted) setAnswer({ report, request })
    }
    // The HTTP client has reported the error; the page shows that the report is missing.
    void getPaymentReport(organizerId, month, token, abort.signal).then(settle, () => settle())

    return () => abort.abort()
  }, [month, organizerId, request, token])

  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  const current = request !== undefined && answer?.request === request ? answer : undefined

  return {
    failed: current !== undefined && !current.report,
    loading: request !== undefined && !current,
    report: current?.report,
    retry,
  }
}
