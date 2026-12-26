import type { EventClassState, EventState, JsonRegistration, Registration, RegistrationGroupMove } from '../types'
import type { EventVitals, FormatOwner } from './event'
import { isEntryEditingClosed } from './event'
import {
  deriveParticipantGroupKey,
  GROUP_KEY_CANCELLED,
  GROUP_KEY_RESERVE,
  getRegistrationGroupDay,
  getRegistrationGroupKey,
  getRegistrationNumberingGroupKey,
  isParticipantGroup,
} from './registration'

type GroupedRegistration = Pick<
  JsonRegistration | Registration,
  'cancelled' | 'cancelReason' | 'class' | 'group' | 'id' | 'startGroup'
>

type RegistrationGroupMoveResult<T extends GroupedRegistration> = {
  invalid: RegistrationGroupMove[]
  items: T[]
}

const copyGroup = (group: GroupedRegistration['group']) => (group ? { ...group } : undefined)

// The day is the trial's calendar day, as the group key names it: two instants of one Helsinki day
// are one group, however the stored date is spelled (KOE-1541).
const sortSnapshot = (a: GroupedRegistration, b: GroupedRegistration) =>
  getRegistrationGroupDay(a.group?.date).localeCompare(getRegistrationGroupDay(b.group?.date)) ||
  // Numbering reads the classes alphabetically, not in the event's class order (classOrder): the
  // shared reserve numbers stay as they are when the secretary reorders the own classes (KOE-674).
  // The event's format participates in the numbering-group key, but not in this order.
  (a.class ?? '').localeCompare(b.class ?? '') ||
  (a.group?.time ?? '').localeCompare(b.group?.time ?? '') ||
  (a.group?.number ?? Number.MAX_SAFE_INTEGER) - (b.group?.number ?? Number.MAX_SAFE_INTEGER)

interface MoveTarget {
  numberingGroupKey: string
  groupKey: string
}

const isInvalidMoveAnchor = <T extends GroupedRegistration>(
  move: RegistrationGroupMove,
  item: T,
  before: T | undefined,
  target: MoveTarget,
  event: FormatOwner
) =>
  !!move.beforeId &&
  (!before ||
    before.id === item.id ||
    getRegistrationNumberingGroupKey(before, event) !== target.numberingGroupKey ||
    // The key names the day and the time of a participant group, so it is the whole comparison.
    getRegistrationGroupKey(before) !== target.groupKey ||
    before.group?.time !== move.group.time)

/**
 * Sorts and renumbers a complete registration snapshot in place. The numbering groups go by the
 * event's format: a WT trial's reserve list is numbered across its classes (`hasSharedReserveList`).
 */
export const normalizeRegistrationGroups = <T extends GroupedRegistration>(items: T[], event: FormatOwner): T[] => {
  items.sort(sortSnapshot)
  const numberingGroups: Record<string, T[]> = {}
  for (const item of items) {
    const key = getRegistrationNumberingGroupKey(item, event)
    const registrations = numberingGroups[key] ?? []
    registrations.push(item)
    numberingGroups[key] = registrations
  }
  for (const registrations of Object.values(numberingGroups)) {
    registrations.forEach((registration, index) => {
      registration.group = {
        ...registration.group,
        key: getRegistrationGroupKey(registration),
        number: index + 1,
      } as T['group']
    })
  }

  return items
}

const applyRegistrationGroupMove = <T extends GroupedRegistration>(
  items: T[],
  move: RegistrationGroupMove,
  insertionsBeforeAnchor: Map<string, number>,
  event: FormatOwner
): boolean => {
  const item = items.find((registration) => registration.id === move.id)
  if (!item) return false

  // A payload from a cached client may still name the UTC day; the group is the day it is on.
  const group = { ...move.group, key: deriveParticipantGroupKey(move.group) }
  const before = move.beforeId ? items.find((registration) => registration.id === move.beforeId) : undefined
  const numberingGroupKey = getRegistrationNumberingGroupKey(
    { ...item, cancelled: group.key === GROUP_KEY_CANCELLED, group },
    event
  )
  if (isInvalidMoveAnchor(move, item, before, { groupKey: group.key, numberingGroupKey }, event)) return false

  const siblings = items.filter(
    (registration) => registration.id !== item.id && getRegistrationGroupKey(registration) === group.key
  )
  const lastNumber = siblings.reduce((last, registration) => Math.max(last, registration.group?.number ?? 0), 0)
  const beforeNumber = before?.group?.number
  const insertionCount = before && beforeNumber !== undefined ? (insertionsBeforeAnchor.get(before.id) ?? 0) + 1 : 0
  if (insertionCount && before) insertionsBeforeAnchor.set(before.id, insertionCount)
  item.group = {
    ...group,
    number: beforeNumber === undefined ? lastNumber + 1 : beforeNumber - 1 / (insertionCount + 1),
  } as T['group']
  item.cancelled = group.key === GROUP_KEY_CANCELLED
  if (item.cancelled) item.cancelReason = move.cancelReason
  else delete item.cancelReason
  // A dog moved back to the reserve list gives its drawn number up here and now (KOE-1428). A
  // cancelled dog keeps its number for the POISSA row on the public list, but a reserve dog has no
  // row there, and its `group.number` is a place in the queue, a numbering of its own: a drawn
  // number left on it showed on the reserve list as if the dog still held it, and sorted the queue
  // by it. Decided here so the admin UI's projection and the Lambda's write drop it alike.
  if (group.key === GROUP_KEY_RESERVE) delete item.startGroup
  return true
}

/**
 * Days of a class whose draw has begun: some participant already holds an entered number. The class view
 * asks it to offer a number instead of a place, and a moved dog's number to see whether it goes along.
 */
export const getDrawnNumberDays = (
  registrations: readonly Pick<GroupedRegistration, 'cancelled' | 'startGroup'>[]
): Set<string> =>
  new Set(
    registrations
      .filter((registration) => !registration.cancelled && registration.startGroup?.date)
      .map((registration) => getRegistrationGroupDay(registration.startGroup?.date))
  )

/** Whether the moves brought a numbered dog to another day or half of a day than it was on. */
const changedStartPlace = (item: GroupedRegistration, before: GroupedRegistration | undefined): boolean => {
  if (!before || !item.startGroup) return false
  const key = getRegistrationGroupKey(item)
  return (
    isParticipantGroup(key) &&
    key !== getRegistrationGroupKey(before) &&
    key !== deriveParticipantGroupKey(item.startGroup)
  )
}

/**
 * The published start placements after the moves (KOE-1705). A dog moved within its day keeps its number
 * under the new time. One moved to another day takes its number along, which no other dog of the trial
 * holds, only when that day of its class already has numbers. Otherwise the number is released and the
 * dog gets one in that day's draw: a single number there would make the whole day read as drawn. The
 * dogs that change day do not count for each other, so the order of the moves does not matter. A
 * cancelled dog keeps its placement, as its row stays on its day.
 */
const moveStartGroups = (source: readonly GroupedRegistration[], items: readonly GroupedRegistration[]): void => {
  const sourceById = new Map(source.map((item) => [item.id, item]))
  const moved = items.filter((item) => changedStartPlace(item, sourceById.get(item.id)))
  const newcomers = new Set(
    moved.filter((item) => getRegistrationGroupDay(item.startGroup?.date) !== getRegistrationGroupDay(item.group?.date))
  )
  const holders = items.filter((item) => !newcomers.has(item))

  for (const item of moved) {
    const { group, startGroup } = item
    const classHolders = holders.filter((holder) => holder.class === item.class)
    const goesAlong = !newcomers.has(item) || getDrawnNumberDays(classHolders).has(getRegistrationGroupDay(group?.date))
    if (group && startGroup && goesAlong) item.startGroup = { ...group, number: startGroup.number }
    else delete item.startGroup
  }
}

/**
 * Applies placement commands and normalizes the affected snapshot. This is
 * deliberately pure so the admin UI and Lambda persist exactly the same
 * ordering decision.
 */
export const applyRegistrationGroupMoves = <T extends GroupedRegistration>(
  source: readonly T[],
  moves: readonly RegistrationGroupMove[],
  event: FormatOwner
): RegistrationGroupMoveResult<T> => {
  if (moves.length === 0) return { invalid: [], items: [...source] }

  const items = source.map((item) => ({ ...item, group: copyGroup(item.group) })) as T[]
  const invalid: RegistrationGroupMove[] = []
  const insertionsBeforeAnchor = new Map<string, number>()

  for (const move of moves) {
    if (!applyRegistrationGroupMove(items, move, insertionsBeforeAnchor, event)) {
      invalid.push(move)
    }
  }

  moveStartGroups(source, items)
  normalizeRegistrationGroups(items, event)

  return {
    invalid,
    items,
  }
}

/**
 * Why a dog cannot be moved between the groups of its class (KOE-1722), by the rules the class view
 * has always held its moves to: nothing moves once the class's entries are closed (a trial that is
 * over, or a class judged, `isEntryEditingClosed`), and once the class is picked or invited a
 * participant does not go back to the reserve list, as the places and their messages are out. The class
 * view, the teams page and PutRegistrationGroups read this one rule.
 */
export type GroupMoveError = 'closed' | 'reserveAfterPicking'

export const groupMoveError = (
  event: EventVitals,
  state: EventClassState | EventState | undefined,
  fromGroupKey: string | undefined,
  toGroupKey: string | undefined,
  now = new Date()
): GroupMoveError | undefined => {
  if (
    (state === 'picked' || state === 'invited') &&
    toGroupKey === GROUP_KEY_RESERVE &&
    isParticipantGroup(fromGroupKey)
  )
    return 'reserveAfterPicking'
  if (isEntryEditingClosed(event, state, now)) return 'closed'
  return undefined
}
