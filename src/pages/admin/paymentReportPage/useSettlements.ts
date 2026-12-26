import type { Settlement } from '@/types'
import { useCallback, useMemo, useState } from 'react'
import { getSettlements } from '@/api/payment'
import { useReportRequest } from './useReportRequest'

/** What our own API knows of a settlement; the rest is Paytrail's, and its list is the fresher one. */
type Standing = Pick<Settlement, 'receivedAt' | 'requestedAt' | 'status'>

/**
 * The club's settlements from Paytrail, and the one chosen: the newest until another is. They are asked for
 * when first shown, and kept while the club stays the same, as Paytrail limits how often it may be asked.
 * `update` keeps where a settlement's report stands, as the page has learned since.
 */
export const useSettlements = (chosenOrganizerId: string | undefined, isShown: boolean) => {
  const [organizerId, setOrganizerId] = useState<string>()
  if (isShown && organizerId !== chosenOrganizerId) setOrganizerId(chosenOrganizerId)

  const ask = useMemo(
    () =>
      organizerId ? (token: string, signal: AbortSignal) => getSettlements(organizerId, token, signal) : undefined,
    [organizerId]
  )
  const { error, failed, loading, report, retry } = useReportRequest(ask)
  const [chosenId, setChosenId] = useState<string>()
  const [updated, setUpdated] = useState<Record<string, Standing>>({})

  const update = useCallback(
    ({ receivedAt, requestedAt, settlementId, status }: Settlement) =>
      setUpdated((known) => ({ ...known, [settlementId]: { receivedAt, requestedAt, status } })),
    []
  )
  const settlements = (report ?? []).map((settlement) => ({ ...settlement, ...updated[settlement.settlementId] }))

  return {
    choose: setChosenId,
    chosen: settlements.find(({ settlementId }) => settlementId === chosenId) ?? settlements.at(0),
    error,
    failed,
    loading,
    retry,
    settlements,
    update,
  }
}
