import type { Settlement, SettlementReportContent } from '@/types'
import { useAtomValue } from 'jotai'
import { useCallback, useEffect, useRef, useState } from 'react'
import { getSettlementReport, requestSettlementReport } from '@/api/payment'
import { validIdTokenAtom } from '../../state'

/** How often and how long the page looks for a report it waits for. */
const LOOK_INTERVAL_MS = 5_000
const LOOK_FOR_MS = 60_000

/** `paused`: the report has not come in the time the page waits for it, and may still come. */
type Progress = 'idle' | 'loading' | 'paused' | 'waiting'

interface State {
  /** Why the last call failed, and which one it was. */
  failure?: { call: 'look' | 'request'; error: unknown }
  /** The report last asked for never came. */
  notReceived: boolean
  progress: Progress
  report?: SettlementReportContent
}

/** What a look starts as: a report asked for is waited for from the first one on. */
const progressOf = ({ requestedAt }: Settlement): Progress => (requestedAt ? 'waiting' : 'loading')

/** Whether a report was waited for and is no more, though none has come since. */
const hasFailedToCome = (before: Settlement, now: Settlement): boolean =>
  before.requestedAt !== undefined && now.requestedAt === undefined && before.receivedAt === now.receivedAt

/**
 * One settlement's report: shown when it has come, fetched from Paytrail on `request`, and waited for by
 * asking our own API, for a minute at a time (`look` starts anew). A report on the page stays there while a
 * new one is waited for. `settlement` is what is known of it, and `onChange` tells when that changes.
 * Mount it anew for another settlement; leaving stops the waiting.
 */
export const useSettlementReport = (
  organizerId: string,
  settlement: Settlement,
  onChange: (settlement: Settlement) => void
) => {
  const { settlementId } = settlement
  const token = useAtomValue(validIdTokenAtom)
  const known = useRef(settlement)
  // One never asked for has nothing to look at.
  const [round, setRound] = useState(settlement.status === 'new' ? 0 : 1)
  const [state, setState] = useState<State>({ notReceived: false, progress: round ? progressOf(settlement) : 'idle' })

  const learn = useCallback(
    (now: Settlement) => {
      known.current = now
      onChange(now)
    },
    [onChange]
  )

  useEffect(() => {
    if (!round || !token) return

    const abort = new AbortController()
    const giveUpAt = Date.now() + LOOK_FOR_MS
    let timer: ReturnType<typeof setTimeout> | undefined

    const look = async () => {
      try {
        const { report, ...now } = await getSettlementReport(organizerId, settlementId, token, abort.signal)
        if (abort.signal.aborted) return

        const notReceived = hasFailedToCome(known.current, now)
        learn(now)
        const isWaited = now.requestedAt !== undefined
        const isInTime = Date.now() < giveUpAt
        if (isWaited && isInTime) timer = setTimeout(() => void look(), LOOK_INTERVAL_MS)
        const waiting = isInTime ? 'waiting' : 'paused'
        setState({ notReceived, progress: isWaited ? waiting : 'idle', report })
      } catch (error) {
        // The HTTP client has reported it.
        if (!abort.signal.aborted) {
          setState((earlier) => ({ ...earlier, failure: { call: 'look', error }, progress: 'idle' }))
        }
      }
    }
    void look()

    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [learn, organizerId, round, settlementId, token])

  const look = useCallback(() => {
    setState((earlier) => ({ ...earlier, failure: undefined, progress: progressOf(known.current) }))
    setRound((count) => count + 1)
  }, [])

  // Asked for by an earlier visit, whose answer came only after this one had begun.
  useEffect(() => {
    if (!settlement.requestedAt || settlement.requestedAt === known.current.requestedAt) return

    known.current = settlement
    look()
  }, [look, settlement])

  const request = async () => {
    if (!token) return

    setState((earlier) => ({ ...earlier, failure: undefined, notReceived: false, progress: 'waiting' }))
    try {
      learn(await requestSettlementReport(organizerId, settlementId, known.current.receivedAt !== undefined, token))
      look()
    } catch (error) {
      setState((earlier) => ({ ...earlier, failure: { call: 'request', error }, progress: 'idle' }))
    }
  }

  return { ...state, look, request }
}
