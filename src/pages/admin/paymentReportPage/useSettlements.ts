import type { Settlement } from '@/types'
import { useCallback, useMemo, useState } from 'react'
import { getSettlements } from '@/api/payment'
import { useReportRequest } from './useReportRequest'

/**
 * The club's settlements from Paytrail, and the one chosen: the newest until another is. Nothing is asked
 * for without a club. `update` keeps what the page has learned of one since, as the list is not asked for
 * again: Paytrail limits how often it may be.
 */
export const useSettlements = (organizerId: string | undefined) => {
  const ask = useMemo(
    () =>
      organizerId ? (token: string, signal: AbortSignal) => getSettlements(organizerId, token, signal) : undefined,
    [organizerId]
  )
  const { error, failed, loading, report, retry } = useReportRequest(ask)
  const [chosenId, choose] = useState<string>()
  const [updated, setUpdated] = useState<Record<string, Settlement>>({})

  const update = useCallback(
    (settlement: Settlement) => setUpdated((known) => ({ ...known, [settlement.settlementId]: settlement })),
    []
  )
  const settlements = report?.map((settlement) => updated[settlement.settlementId] ?? settlement)

  return {
    choose,
    chosen: settlements?.find(({ settlementId }) => settlementId === chosenId) ?? settlements?.[0],
    error,
    failed,
    loading,
    retry,
    settlements,
    update,
  }
}
