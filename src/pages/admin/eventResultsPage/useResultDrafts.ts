import type { FormatOwner } from '@/lib/event'
import type { EventResult, Registration, StoredEventResult } from '@/types'
import type { ResultEdit } from '../../components/stationScoring/types'
import type { RebasedEdit, ResultDraft, TouchedDraft } from './resultDraft'
import { useCallback, useMemo, useState } from 'react'
import { certificateOf } from '@/lib/certificates'
import { formatTypeOf } from '@/lib/event'
import { getRegistrationClass } from '@/lib/registration'
import { heldTasks, outcomeDiffers } from '@/lib/resultTasks'
import { seededResultEdit } from '../../components/stationScoring/types'
import { heldDraft, rebaseResultEdit, shownDraft } from './resultDraft'

/** One dog's draft as it would be saved, the version it started from and whether its outcome was touched. */
type RebasedDraft = RebasedEdit & Pick<TouchedDraft, 'outcomeTouched' | 'version'>

/** What a post's save could not take of a dog's edit. */
type HeldPart = 'certificate' | 'scores'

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

  const shown = useCallback(
    (id: string, draft: ResultDraft): ResultDraft =>
      shownDraft(
        { ...draft, outcomeTouched: byTouch && touched.has(id) },
        registrationOf(id)?.eventResult,
        readingOf(id)
      ),
    [byTouch, readingOf, registrationOf, touched]
  )
  const edits = useMemo(
    () => Object.fromEntries(Object.entries(drafts).map(([id, draft]) => [id, shown(id, draft).edit])),
    [drafts, shown]
  )

  /** An edit that has become what is stored, on saving it as it stands, is no edit and goes. */
  const changeEdit = useCallback(
    (id: string, edit: ResultEdit, isClean: (saved: ResultEdit) => boolean) => {
      const stored = registrationOf(id)?.eventResult
      const outcomeTouched = touched.has(id) || outcomeDiffers(edit, edits[id] ?? stored)
      if (outcomeTouched) setTouched((prev) => new Set(prev).add(id))
      setDrafts((prev) => {
        const draft: ResultDraft = { edit, version: id in prev ? shown(id, prev[id]).version : stored }
        if (!isClean(rebase({ ...draft, outcomeTouched }, id, stored).edit)) return { ...prev, [id]: draft }
        const { [id]: _clean, ...rest } = prev
        return rest
      })
    },
    [edits, rebase, registrationOf, shown, touched]
  )

  /**
   * What saving a dog's edit would send on the given stored result. A dog with no edit has changed
   * nothing, so it sends what is stored.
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
   * Takes the settled dogs' edits off the screen, but for what a post's save could not take: a score typed at
   * another post, or at an exercise that has since moved (KOE-1696), and a certificate (KOE-1704). They stay
   * for the whole round to save (`heldDraft`). `settled` is each dog's result as the save's answer has it: the
   * list may not have it yet. A dog the secretary left as stored in a dispute (`leftAsStored`) holds no score,
   * since a later save would write back the version just turned down. A certificate is never in a post's
   * dispute, so it stays. How the round ended is settled either way, so no settled dog's outcome is touched any
   * more. Answers what was held.
   */
  const settleEdits = useCallback(
    (settled: readonly StoredEventResult[], leftAsStored: (id: string) => boolean): ReadonlySet<HeldPart> => {
      const results = new Map(settled.map(({ eventResult, id }) => [id, eventResult]))
      const remainderOf = (id: string, draft: ResultDraft): { draft?: ResultDraft; held: HeldPart[] } => {
        const registration = registrationOf(id)
        const stored = results.get(id)
        if (!stored) return { draft, held: [] }
        if (!exercisesOnView || !registration) return { held: [] }
        const here = exercisesOnView(registration)
        const { certificate, tasks } = rebase(draft, id, stored).edit
        const scores = !leftAsStored(id) && heldTasks(tasks, stored.tasks, here).length > 0
        const held: HeldPart[] = scores ? ['scores'] : []
        if (certificate !== certificateOf(stored)) held.push('certificate')
        if (held.length === 0) return { held }
        const holds = (exercise: number) => scores && !here.includes(exercise)
        return { draft: heldDraft(draft, stored, holds, readingOf(id)), held }
      }
      const held = new Set(Object.entries(drafts).flatMap(([id, draft]) => remainderOf(id, draft).held))
      setTouched((prev) => new Set([...prev].filter((id) => !results.has(id))))
      setDrafts((prev) =>
        Object.fromEntries(
          Object.entries(prev).flatMap(([id, draft]) => {
            const remainder = remainderOf(id, draft).draft
            return remainder ? [[id, remainder]] : []
          })
        )
      )
      return held
    },
    [drafts, exercisesOnView, readingOf, rebase, registrationOf]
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
