import type { FormatOwner } from '@/lib/event'
import type { EventResult, Registration } from '@/types'
import type { ResultEdit } from '../../components/stationScoring/types'
import type { RebasedEdit, ResultDraft, TouchedDraft } from './resultDraft'
import { useCallback, useMemo, useState } from 'react'
import { formatTypeOf } from '@/lib/event'
import { getRegistrationClass } from '@/lib/registration'
import { heldTasks, outcomeDiffers } from '@/lib/resultTasks'
import { seededResultEdit } from '../../components/stationScoring/types'
import { rebaseResultEdit } from './resultDraft'

/** One dog's draft as it would be saved, the version it started from and whether its outcome was touched. */
type RebasedDraft = RebasedEdit & Pick<TouchedDraft, 'outcomeTouched' | 'version'>

/**
 * The results page's unsaved edits, each with what it started from (`ResultDraft`, KOE-1701). The page reads
 * `edits`, what the secretary has on screen, and `rebasedEdit`, what saving it would send; every way an edit
 * ends is an action here, so an edit and its start go together. `exercisesOnView` is set in a post's own view.
 */
export const useResultDrafts = (
  registrations: readonly Registration[],
  event: FormatOwner,
  exercisesOnView: ((registration: Registration) => number[]) | undefined
) => {
  const [drafts, setDrafts] = useState<Record<string, ResultDraft>>({})
  // The dogs whose outcome was touched (`outcomeTouched`), kept past a draft that goes for being what is stored:
  // after a lost answer the row may only look so, and the dog's next draft has to know.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set())

  const edits = useMemo(() => Object.fromEntries(Object.entries(drafts).map(([id, { edit }]) => [id, edit])), [drafts])

  const registrationOf = useCallback((id: string) => registrations.find((reg) => reg.id === id), [registrations])

  const readingOf = useCallback(
    (id: string) => {
      const registration = registrationOf(id)
      return { eventClass: registration && getRegistrationClass(registration, event), eventType: formatTypeOf(event) }
    },
    [event, registrationOf]
  )

  // Only a post's own view goes by the touch. A whole round is saved by its version, so an outcome changed back is
  // no change there, and the draft may have been touched in the other view.
  const byTouch = exercisesOnView !== undefined
  const rebase = useCallback(
    ({ outcomeTouched, ...draft }: TouchedDraft, id: string, current: EventResult | undefined): RebasedEdit =>
      rebaseResultEdit({ ...draft, outcomeTouched: byTouch && outcomeTouched }, current, readingOf(id)),
    [byTouch, readingOf]
  )

  /** An edit that has become what is stored, on saving it as it stands, is no edit and goes. */
  const changeEdit = useCallback(
    (id: string, edit: ResultEdit, isClean: (saved: ResultEdit) => boolean) => {
      const stored = registrationOf(id)?.eventResult
      const outcomeTouched = touched.has(id) || outcomeDiffers(edit, drafts[id]?.edit ?? stored)
      if (outcomeTouched) setTouched((prev) => new Set(prev).add(id))
      setDrafts((prev) => {
        const draft: ResultDraft = { edit, version: id in prev ? prev[id].version : stored }
        if (!isClean(rebase({ ...draft, outcomeTouched }, id, stored).edit)) return { ...prev, [id]: draft }
        const { [id]: _clean, ...rest } = prev
        return rest
      })
    },
    [drafts, rebase, registrationOf, touched]
  )

  /**
   * What saving a dog's edit would send on the given stored result. A dog with no edit, whose row was taken back
   * while a save that then lost was on its way, has changed nothing, so it sends what is stored.
   */
  const rebasedEdit = useCallback(
    (id: string, current: EventResult | undefined): RebasedDraft => {
      const stored = registrationOf(id)?.eventResult
      const { eventClass, eventType: type } = readingOf(id)
      const draft: ResultDraft = drafts[id] ?? { edit: seededResultEdit(stored, type, eventClass), version: stored }
      const outcomeTouched = id in drafts && touched.has(id)
      return { ...rebase({ ...draft, outcomeTouched }, id, current), outcomeTouched, version: draft.version }
    },
    [drafts, readingOf, rebase, registrationOf, touched]
  )

  /**
   * Takes the settled dogs' edits off the screen, but for a score a post's save could not take (KOE-1696): typed
   * at another post, or at an exercise that has since moved, it stays for the whole round to save. A dog the
   * secretary left as stored in a dispute (`leftAsStored`) holds nothing: its edit carries the version just
   * turned down, which a later save would write back. Answers whether a settled dog stayed.
   */
  const settleEdits = useCallback(
    (settled: (id: string) => boolean, leftAsStored: (id: string) => boolean) => {
      const holdsScores = (id: string, draft: ResultDraft) => {
        const registration = registrationOf(id)
        if (!exercisesOnView || !registration || leftAsStored(id)) return false
        const stored = registration.eventResult
        return heldTasks(rebase(draft, id, stored).edit.tasks, stored?.tasks, exercisesOnView(registration)).length > 0
      }
      const held = Object.entries(drafts).some(([id, draft]) => settled(id) && holdsScores(id, draft))
      setTouched(
        (prev) => new Set([...prev].filter((id) => !(id in drafts && settled(id)) || holdsScores(id, drafts[id])))
      )
      setDrafts((prev) =>
        Object.fromEntries(Object.entries(prev).filter(([id, draft]) => !settled(id) || holdsScores(id, draft)))
      )
      return held
    },
    [drafts, exercisesOnView, rebase, registrationOf]
  )

  /** The list as the server has it: edits of dogs no longer on the sheet go, the rest stay. */
  const keepDogs = useCallback(
    (present: ReadonlySet<string>) =>
      setDrafts((prev) => Object.fromEntries(Object.entries(prev).filter(([id]) => present.has(id)))),
    []
  )

  const cancelEdits = useCallback(() => {
    setDrafts({})
    setTouched(new Set())
  }, [])

  return { cancelEdits, changeEdit, edits, keepDogs, rebasedEdit, settleEdits }
}
