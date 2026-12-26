import { useAtomValue } from 'jotai'
import { useCallback, useEffect, useState } from 'react'
import { validIdTokenAtom } from '../../state'

type AskReport<T> = (token: string, signal: AbortSignal) => Promise<T>

interface Answer<T> {
  /** Which request and try this answers, so a report is never shown under another choice. */
  ask: AskReport<T>
  attempt: number
  /** Why the request failed. */
  error?: unknown
  /** Missing when the request failed. */
  report?: T
}

/** Asks for a report, again on `retry`. `ask` is memoized by what it asks for; without it nothing is asked. */
export const useReportRequest = <T>(ask: AskReport<T> | undefined) => {
  const token = useAtomValue(validIdTokenAtom)
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<Answer<T>>()

  useEffect(() => {
    if (!ask || !token) return

    const abort = new AbortController()
    const settle = (result: Pick<Answer<T>, 'error' | 'report'>) => {
      if (!abort.signal.aborted) setAnswer({ ...result, ask, attempt })
    }
    // The HTTP client has reported the error; the page shows that the report is missing.
    void ask(token, abort.signal).then(
      (report) => settle({ report }),
      (error: unknown) => settle({ error })
    )

    return () => abort.abort()
  }, [ask, attempt, token])

  const retry = useCallback(() => setAttempt((count) => count + 1), [])
  const current = ask && answer?.ask === ask && answer.attempt === attempt ? answer : undefined

  return {
    error: current?.error,
    failed: current !== undefined && !current.report,
    loading: ask !== undefined && !current,
    report: current?.report,
    retry,
  }
}
