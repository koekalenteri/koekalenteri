import { useCallback, useEffect, useRef } from 'react'

interface DebounceOptions {
  /**
   * Deliver a pending call at once when focus leaves the element that had it when the call was made:
   * the field a value is typed into. A value typed just before the next field or Tallenna is clicked
   * is then there for that click to see, instead of arriving after it (KOE-1483).
   *
   * `'group'` is for a field of several elements in a `role="group"`, such as a date's day, month and
   * year: the call waits while focus moves between them and is delivered when it leaves them all (KOE-1779).
   */
  readonly flushOnBlur?: boolean | 'group'
}

export default function useDebouncedCallback<T extends (...args: never[]) => unknown>(
  callback?: T,
  wait = 100,
  { flushOnBlur = false }: DebounceOptions = {}
): (...args: Parameters<T>) => unknown {
  const timeout = useRef<ReturnType<typeof globalThis.setTimeout> | undefined>(undefined)
  const pending = useRef<(() => void) | undefined>(undefined)
  const blurTarget = useRef<Element | undefined>(undefined)
  const cb = useRef(callback)
  cb.current = callback

  const flush = useCallback((left?: Event) => {
    const next = left instanceof FocusEvent ? left.relatedTarget : null
    if (next instanceof Node && blurTarget.current?.contains(next)) return

    const run = pending.current
    globalThis.clearTimeout(timeout.current)
    timeout.current = undefined
    pending.current = undefined
    blurTarget.current?.removeEventListener('focusout', flush)
    blurTarget.current = undefined
    run?.()
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: we need to clear the timeout when wait changes
  useEffect(
    () => () => {
      // With nothing pending, a flush only clears the timer and the listener.
      pending.current = undefined
      flush()
    },
    [flush, wait]
  )

  return useCallback(
    (...args) => {
      clearTimeout(timeout.current)
      pending.current = () => cb.current?.apply(null, args)
      timeout.current = globalThis.setTimeout(() => flush(), wait)

      const focused = document.activeElement
      if (!flushOnBlur || !focused || focused === document.body) return
      const target = (flushOnBlur === 'group' && focused.closest('[role="group"]')) || focused
      if (target === blurTarget.current) return
      blurTarget.current?.removeEventListener('focusout', flush)
      blurTarget.current = target
      target.addEventListener('focusout', flush)
    },
    [flush, flushOnBlur, wait]
  )
}
