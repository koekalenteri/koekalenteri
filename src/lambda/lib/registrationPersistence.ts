import type { AuditActor } from '../../lib/audit'
import type { FormatOwner } from '../../lib/event'
import type { JsonConfirmedEvent, JsonRegistration, Patch } from '../../types'
import { moveStartGroups, normalizeRegistrationGroups } from '../../lib/registrationGroups'
import { applyPatchesById, patchMerge } from '../../lib/utils'
import { fixRegistrationGroups, lockRegistrationGroups, lockRegistrationPayments } from './event'
import { planMovedResults } from './eventResults'
import {
  createRegistrationPatch,
  createRegistrationPatches,
  findExistingRegistrationToEventForDog,
  getReadyRegistrationsByEventId,
  patchRegistration,
} from './registration'
import { writeRegistration } from './repositories/registrationRepository'
import { settleStartNumber } from './startNumbers'

interface PersistedRegistration {
  groupPatches: Patch<JsonRegistration>[]
  savedData: JsonRegistration
}

type RegistrationPersistenceResult =
  { conflict: JsonRegistration; kind: 'conflict' } | (PersistedRegistration & { kind: 'saved' })

interface PersistOptions {
  /**
   * The trial, where the save may move dogs that have a result (KOE-1705): the secretary's. A participant's
   * may not: their class closes with the entry and their cancellation the day before the trial, and a
   * refusal would name other entrants' dogs.
   */
  resultsOf?: JsonConfirmedEvent
}

interface SavedEdit {
  resultPatches: Patch<JsonRegistration>[]
  savedData: JsonRegistration
}

/**
 * Saves an edit of a stored registration and what it moves, over the rows as they are under the groups
 * lock. The dog's start number is settled in its new class (`moveStartGroups`, KOE-1781) before the
 * results are planned, as the running order goes by it. The results are of the dogs the edit moves: the
 * edited one, and the ones its new class or its cancellation renumbers (`planMovedResults`, KOE-1705).
 * All is checked before the first write, and the row is written last.
 */
const saveEdit = async (
  data: JsonRegistration,
  existing: JsonRegistration,
  ready: readonly JsonRegistration[],
  event: FormatOwner,
  user: AuditActor,
  resultsOf: JsonConfirmedEvent | undefined
): Promise<SavedEdit> => {
  // Only what the edit changes, since the row may have moved after the edit read it.
  const edited = ready.map((item) => ({
    ...(item.id === data.id ? patchMerge(item, createRegistrationPatch(data, existing)) : item),
  }))
  moveStartGroups(ready, edited)
  const after = normalizeRegistrationGroups<JsonRegistration>(edited, event)
  const writeResults = resultsOf
    ? await planMovedResults({ after, before: ready, event: resultsOf, userName: user.name })
    : undefined
  const resultPatches = (await writeResults?.()) ?? []

  const moved = after.find((item) => item.id === data.id)
  const before = ready.find((item) => item.id === data.id)
  const settled = moved ? await settleStartNumber(before, moved, user) : false
  // Neither the form's copy of the number nor the row read back after the save, which may be an old one,
  // brings back a number just settled.
  const withSettledNumber = (registration: JsonRegistration): JsonRegistration => {
    if (!settled) return registration
    const { startGroup: _startGroup, ...rest } = registration
    return moved?.startGroup ? { ...rest, startGroup: moved.startGroup } : rest
  }

  const saved = await patchRegistration(data.eventId, data.id, existing, withSettledNumber(data))
  return { resultPatches, savedData: withSettledNumber(saved) }
}

const reconcileRegistrationGroups = async (
  registration: JsonRegistration,
  readyRegistrations: readonly JsonRegistration[],
  resultPatches: Patch<JsonRegistration>[],
  event: FormatOwner,
  user: AuditActor
): Promise<PersistedRegistration> => {
  if (registration.state !== 'ready') return { groupPatches: [], savedData: registration }

  const reconciliationRegistrations = [
    ...readyRegistrations.filter((item) => item.id !== registration.id),
    { ...registration, ...(registration.group ? { group: { ...registration.group } } : {}) },
  ]
  const beforeReconciliation = reconciliationRegistrations.map((item) => ({
    ...item,
    ...(item.group ? { group: { ...item.group } } : {}),
  }))
  const reconciled = applyPatchesById(
    await fixRegistrationGroups(reconciliationRegistrations, event, user),
    resultPatches
  )
  const saved = reconciled.find((item) => item.id === registration.id)
  return {
    groupPatches: createRegistrationPatches(reconciled, beforeReconciliation),
    savedData: {
      ...registration,
      ...(saved?.eventResult ? { eventResult: saved.eventResult } : {}),
      group: saved?.group ?? registration.group,
    },
  }
}

export const persistRegistrationWithGroups = async (
  data: JsonRegistration,
  existing: JsonRegistration | undefined,
  event: FormatOwner,
  user: AuditActor,
  { resultsOf }: PersistOptions = {}
): Promise<RegistrationPersistenceResult> => {
  const releasePaymentLock =
    !existing && data.state === 'ready' ? await lockRegistrationPayments(data.eventId) : undefined
  let releaseGroupsLock: (() => Promise<void>) | undefined
  let savedData = data
  try {
    if (releasePaymentLock) {
      const concurrent = await findExistingRegistrationToEventForDog(
        data.eventId,
        data.dog.regNo,
        data.creationIdempotencyKey,
        true
      )
      const isIdempotentRetry =
        concurrent &&
        typeof data.creationIdempotencyKey === 'string' &&
        concurrent.creationIdempotencyKey === data.creationIdempotencyKey
      if (concurrent && !isIdempotentRetry) return { conflict: concurrent, kind: 'conflict' }
      if (concurrent) savedData = concurrent
    }

    releaseGroupsLock = data.state === 'ready' ? await lockRegistrationGroups(data.eventId, 8) : undefined
    // Read under the lock, before the save: nothing else moves the groups until it is released.
    const ready = data.state === 'ready' ? await getReadyRegistrationsByEventId(data.eventId, true) : []
    const edit = existing ? await saveEdit(data, existing, ready, event, user, resultsOf) : undefined
    if (edit) savedData = edit.savedData
    else if (savedData === data) await writeRegistration(data)
    return {
      ...(await reconcileRegistrationGroups(savedData, ready, edit?.resultPatches ?? [], event, user)),
      kind: 'saved',
    }
  } finally {
    if (releaseGroupsLock) await releaseGroupsLock()
    if (releasePaymentLock) await releasePaymentLock()
  }
}
