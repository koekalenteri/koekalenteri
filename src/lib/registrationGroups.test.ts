import type { DayKey, DogEvent, JsonRegistration, OwnClass, RegistrationGroupMove } from '../types'
import type { FormatOwner } from './event'
import { legacyDayValue } from '../test-utils/finnishDays'
import { GROUP_KEY_CANCELLED } from './registration'
import {
  applyRegistrationGroupMoves,
  getDrawnNumberDays,
  groupMoveError,
  moveStartGroups,
  normalizeRegistrationGroups,
} from './registrationGroups'

/** The event the snapshots belong to: its format decides how the reserves are numbered. */
const NOME_B = { eventType: 'NOME-B' }
const NOWT = { eventType: 'NOWT' }

const registration = (id: string, number: number): JsonRegistration =>
  ({
    cancelled: false,
    class: 'ALO',
    eventId: 'event',
    eventType: 'NOME-B',
    group: { key: 'reserve', number },
    id,
  }) as JsonRegistration

describe('applyRegistrationGroupMoves', () => {
  it('inserts before an anchor and normalizes the complete snapshot', () => {
    const result = applyRegistrationGroupMoves(
      [registration('a', 1), registration('b', 2), registration('c', 3)],
      [{ beforeId: 'a', group: { key: 'reserve' }, id: 'c' }],
      NOME_B
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 3],
    ])
  })

  it('reports an invalid anchor without changing the snapshot', () => {
    const source = [registration('a', 1)]
    const move = { beforeId: 'missing', group: { key: 'reserve' }, id: 'a' }
    const result = applyRegistrationGroupMoves(source, [move], NOME_B)

    expect(result.invalid).toEqual([move])
    expect(result.items).toEqual(source)
  })

  it('rejects an anchor from another reserve numbering group', () => {
    const source = [registration('alo', 1), { ...registration('avo', 1), class: 'AVO' as const }]
    const move = { beforeId: 'avo', group: { key: 'reserve' }, id: 'alo' }

    const result = applyRegistrationGroupMoves(source, [move], NOME_B)

    expect(result.invalid).toEqual([move])
    expect(result.items).toEqual(source)
  })

  it('rejects an anchor in another participant date or time group', () => {
    const source = [
      {
        ...registration('target', 1),
        group: { date: '2026-06-01' as const, key: '2026-06-01-ap', number: 1, time: 'ap' as const },
      },
      {
        ...registration('anchor', 1),
        group: { date: '2026-06-01' as const, key: '2026-06-01-ip', number: 1, time: 'ip' as const },
      },
    ]
    const move = {
      beforeId: 'anchor',
      group: { date: '2026-06-01' as const, key: '2026-06-01-ap', time: 'ap' as const },
      id: 'target',
    }

    const result = applyRegistrationGroupMoves(source, [move], NOME_B)

    expect(result.invalid).toEqual([move])
    expect(result.items.find((item) => item.id === 'target')?.group).toEqual(source[0].group)
  })

  it('keeps registrations without a group in the reserve group', () => {
    const source = [{ ...registration('unassigned', 1), group: undefined }, registration('moved', 1)]

    const result = applyRegistrationGroupMoves(source, [{ group: { key: 'reserve' }, id: 'moved' }], NOME_B)

    expect(result.items.find((item) => item.id === 'unassigned')?.group?.key).toBe('reserve')
  })

  it('uses the cancelled group key for cancelled registrations', () => {
    const source = [
      { ...registration('cancelled', 1), cancelled: true, group: { key: 'reserve', number: 1 } },
      registration('moved', 1),
    ]

    const result = applyRegistrationGroupMoves(source, [{ group: { key: 'reserve' }, id: 'moved' }], NOME_B)

    expect(result.items.find((item) => item.id === 'cancelled')?.group?.key).toBe(GROUP_KEY_CANCELLED)
  })

  it('clears the cancellation reason when moving out of the cancelled group', () => {
    const source = [
      {
        ...registration('cancelled', 1),
        cancelled: true,
        cancelReason: 'Unable to attend',
        group: { key: 'cancelled', number: 1 },
      },
    ]

    const result = applyRegistrationGroupMoves(source, [{ group: { key: 'reserve' }, id: 'cancelled' }], NOME_B)

    expect(result.items[0]).toMatchObject({ cancelled: false, group: { key: 'reserve' } })
    expect(result.items[0]).not.toHaveProperty('cancelReason')
  })

  it('keeps the established ordering when registrations have no class', () => {
    const participantGroup = { date: '2026-06-01' as const, key: '2026-06-01-ap', time: 'ap' as const }
    const source = [
      { ...registration('first', 1), class: undefined, eventType: 'ZZZ', group: { ...participantGroup, number: 1 } },
      { ...registration('second', 2), class: undefined, eventType: 'AAA', group: { ...participantGroup, number: 2 } },
      { ...registration('moved', 3), class: undefined, eventType: 'ZZZ', group: { ...participantGroup, number: 3 } },
    ]

    const result = applyRegistrationGroupMoves(source, [{ group: participantGroup, id: 'moved' }], NOME_B)

    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['first', 1],
      ['second', 2],
      ['moved', 3],
    ])
  })

  it('moves a registration across groups and clears cancellation', () => {
    const source = [
      registration('reserve', 1),
      { ...registration('participant', 1), group: { key: '2026-01-01-ap', number: 1 } },
    ]

    const result = applyRegistrationGroupMoves(
      source,
      [{ beforeId: 'participant', group: { key: '2026-01-01-ap' }, id: 'reserve' }],
      NOME_B
    )

    expect(result.items.find((item) => item.id === 'reserve')).toMatchObject({
      cancelled: false,
      group: { key: '2026-01-01-ap', number: 1 },
    })
  })

  it('moves a registration to cancelled with its reason', () => {
    const result = applyRegistrationGroupMoves(
      [registration('a', 1)],
      [{ cancelReason: 'withdrawn', group: { key: GROUP_KEY_CANCELLED }, id: 'a' }],
      NOME_B
    )

    expect(result.items[0]).toMatchObject({
      cancelled: true,
      cancelReason: 'withdrawn',
      group: { key: GROUP_KEY_CANCELLED, number: 1 },
    })
  })

  /**
   * A drawn number belongs to the dog that starts under it. Left on a dog moved back to the reserve
   * list, it showed on the reserve list as the dog's number and sorted the queue by it (KOE-1428).
   */
  it('drops the drawn start number when a dog is moved to the reserve list (KOE-1428)', () => {
    const startGroup = { date: '2026-09-12' as const, key: 'ALO-AP', number: 2, time: 'ap' as const }
    const source: JsonRegistration[] = [
      { ...registration('a', 1), group: { ...startGroup, number: 1 } },
      { ...registration('b', 2), group: { ...startGroup }, startGroup },
    ]
    const result = applyRegistrationGroupMoves(source, [{ group: { key: 'reserve' }, id: 'b' }], NOME_B)

    expect(result.invalid).toEqual([])
    expect(result.items.find((item) => item.id === 'b')).toMatchObject({ group: { key: 'reserve', number: 1 } })
    expect(result.items.find((item) => item.id === 'b')).not.toHaveProperty('startGroup')
    // The source snapshot is the caller's: the patch is computed against it.
    expect(source[1].startGroup).toEqual(startGroup)
  })

  it('keeps the drawn start number on a cancellation and on a move within the list', () => {
    const startGroup = { date: '2026-09-12' as const, key: 'ALO-AP', number: 2, time: 'ap' as const }
    const source: JsonRegistration[] = [
      { ...registration('a', 1), group: { ...startGroup, number: 1 } },
      { ...registration('b', 2), group: { ...startGroup }, startGroup },
    ]

    const cancelled = applyRegistrationGroupMoves(source, [{ group: { key: GROUP_KEY_CANCELLED }, id: 'b' }], NOME_B)
    expect(cancelled.items.find((item) => item.id === 'b')?.startGroup).toEqual(startGroup)

    const moved = applyRegistrationGroupMoves(
      source,
      [{ beforeId: 'a', group: { date: '2026-09-12' as const, key: 'ALO-AP', time: 'ap' as const }, id: 'b' }],
      NOME_B
    )
    expect(moved.items.find((item) => item.id === 'b')?.startGroup).toEqual(startGroup)
  })

  describe('the published start placement of a dog moved to another day (KOE-1705)', () => {
    const first = { date: '2026-09-12' as const, key: '2026-09-12-ap', time: 'ap' as const }
    const firstAfternoon = { date: '2026-09-12' as const, key: '2026-09-12-ip', time: 'ip' as const }
    const second = { date: '2026-09-13' as const, key: '2026-09-13-ip', time: 'ip' as const }
    const secondMorning = { date: '2026-09-13' as const, key: '2026-09-13-ap', time: 'ap' as const }
    const numbered = (id: string, group: RegistrationGroupMove['group'], number: number): JsonRegistration => ({
      ...registration(id, 1),
      group: { ...group, number: 1 },
      startGroup: { ...group, number },
    })
    const cancelled = (dog: JsonRegistration): JsonRegistration => ({
      ...dog,
      cancelled: true,
      group: { key: GROUP_KEY_CANCELLED, number: 1 },
    })
    const dog = numbered('b', first, 7)
    /** Where each dog's number is after the moves, by the dog. */
    const placementsAfter = (source: JsonRegistration[], ...moves: [string, RegistrationGroupMove['group']][]) => {
      const { items } = applyRegistrationGroupMoves(
        source,
        moves.map(([id, group]) => ({ group, id })),
        NOME_B
      )
      return Object.fromEntries(items.map(({ id, startGroup }) => [id, startGroup]))
    }

    it('takes the new day and time under its number when that day has numbers', () => {
      // The other dog drew for the morning: the numbers are the day's, not the half's.
      const { b } = placementsAfter([dog, numbered('x', secondMorning, 21)], ['b', second])

      expect(b).toEqual({ ...second, number: 7 })
      expect(dog.startGroup).toEqual({ ...first, number: 7 })
    })

    it.each([
      ['nobody has', []],
      ['only a cancelled dog has', [cancelled(numbered('x', second, 21))]],
      ['only another class has', [{ ...numbered('x', second, 21), class: 'AVO' as const }]],
      ['only a dog the same request takes away has', [numbered('away', second, 21)]],
    ])('releases the number when the new day has none: %s one', (_case, others) => {
      const away: [string, RegistrationGroupMove['group']][] = others.some(({ id }) => id === 'away')
        ? [['away', { key: GROUP_KEY_CANCELLED }]]
        : []

      expect(placementsAfter([dog, ...others], ['b', second], ...away).b).toBeUndefined()
      expect(placementsAfter([dog, ...others], ...away, ['b', second]).b).toBeUndefined()
    })

    it('releases every dog moved in one request to a day without numbers, in either order', () => {
      const source = [dog, numbered('c', first, 8), numbered('x', first, 9)]
      const released = { b: undefined, c: undefined, x: { ...first, number: 9 } }

      expect(placementsAfter(source, ['b', second], ['c', second])).toEqual(released)
      expect(placementsAfter(source, ['c', second], ['b', second])).toEqual(released)
    })

    it('stays with the dog within the day, also when it is the only one with a number', () => {
      expect(placementsAfter([dog], ['b', firstAfternoon]).b).toEqual({ ...firstAfternoon, number: 7 })
    })

    it('follows the same rule for a cancelled dog brought back, which keeps it on its own day', () => {
      const back = cancelled(dog)

      expect(placementsAfter([back], ['b', first]).b).toEqual({ ...first, number: 7 })
      expect(placementsAfter([back], ['b', second]).b).toBeUndefined()
      expect(placementsAfter([back, numbered('x', second, 21)], ['b', second]).b).toEqual({ ...second, number: 7 })
    })

    it('is released from two dogs that change days with each other, in either order', () => {
      const source = [dog, numbered('x', second, 21)]
      const released = { b: undefined, x: undefined }

      expect(placementsAfter(source, ['b', second], ['x', first])).toEqual(released)
      expect(placementsAfter(source, ['x', first], ['b', second])).toEqual(released)
    })

    it('leaves a dog the request does not move, also one moved to its day before numbers went along', () => {
      const movedEarlier = { ...numbered('old', second, 3), startGroup: { ...first, number: 3 } }

      expect(placementsAfter([dog, movedEarlier], ['b', firstAfternoon]).old).toEqual({ ...first, number: 3 })
    })

    it('stays within the group, and gives no number to a dog without one', () => {
      expect(placementsAfter([dog], ['b', first]).b).toEqual({ ...first, number: 7 })
      expect(
        placementsAfter([{ ...dog, startGroup: undefined }, numbered('x', second, 21)], ['b', second]).b
      ).toBeUndefined()
    })
  })

  it('applies a batch of moves before normalizing all affected groups', () => {
    const source = [registration('a', 1), registration('b', 2), registration('c', 3)]

    const result = applyRegistrationGroupMoves(
      source,
      [
        { beforeId: 'a', group: { key: 'reserve' }, id: 'c' },
        { group: { key: 'reserve' }, id: 'b' },
      ],
      NOME_B
    )

    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 3],
    ])
  })

  it('preserves move order when multiple moves share an anchor', () => {
    const source = [registration('a', 1), registration('b', 2), registration('c', 3), registration('d', 4)]

    const result = applyRegistrationGroupMoves(
      source,
      [
        { beforeId: 'a', group: { key: 'reserve' }, id: 'c' },
        { beforeId: 'a', group: { key: 'reserve' }, id: 'd' },
      ],
      NOME_B
    )

    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['c', 1],
      ['d', 2],
      ['a', 3],
      ['b', 4],
    ])
  })
})

describe("a WT trial's shared reserve list", () => {
  const wtRegistration = (id: string, cls: string, number: number): JsonRegistration =>
    ({
      cancelled: false,
      class: cls,
      eventId: 'event',
      eventType: 'NOWT',
      group: { key: 'reserve', number },
      id,
    }) as JsonRegistration

  // KOE-1718: an unofficial trial that follows NOWT numbers its reserves as NOWT does.
  it('numbers the reserves of an unofficial trial that follows NOWT into one queue', () => {
    const items = normalizeRegistrationGroups([wtRegistration('alo-1', 'ALO', 1), wtRegistration('avo-1', 'AVO', 1)], {
      eventType: 'WT-harjoitus',
      officialFormat: 'NOWT',
    })
    const own = normalizeRegistrationGroups([wtRegistration('alo-1', 'ALO', 1), wtRegistration('avo-1', 'AVO', 1)], {
      eventType: 'WT-harjoitus',
    })

    expect(items.map((item) => [item.id, item.group?.number])).toEqual([
      ['alo-1', 1],
      ['avo-1', 2],
    ])
    expect(own.map((item) => [item.id, item.group?.number])).toEqual([
      ['alo-1', 1],
      ['avo-1', 1],
    ])
  })

  // KOE-674: the event's class order is for reading the lists; the reserve numbers do not move with it.
  it('keeps the reserve numbers when the secretary reorders the own classes', () => {
    const reserves = () => [wtRegistration('vet-1', 'VET10', 1), wtRegistration('derby-1', 'DERBY', 1)]
    const numbers = (ownClasses: OwnClass[]) => {
      const event: FormatOwner & Pick<DogEvent, 'ownClasses'> = {
        eventType: 'WT-harjoitus',
        officialFormat: 'NOWT',
        ownClasses,
      }
      return normalizeRegistrationGroups(reserves(), event).map((item) => [item.id, item.group?.number])
    }
    const vetFirst: OwnClass[] = [
      { code: 'VET10', name: { fi: 'Veteraanit' } },
      { code: 'DERBY', name: { fi: 'Derby' } },
    ]

    expect(numbers(vetFirst)).toEqual([
      ['derby-1', 1],
      ['vet-1', 2],
    ])
    expect(numbers([...vetFirst].reverse())).toEqual(numbers(vetFirst))
  })

  it('numbers every class into one queue (KOE-912)', () => {
    const items = normalizeRegistrationGroups(
      [
        wtRegistration('alo-1', 'ALO', 1),
        wtRegistration('avo-1', 'AVO', 1),
        wtRegistration('voi-1', 'VOI', 1),
        wtRegistration('alo-2', 'ALO', 2),
      ],
      NOWT
    )

    expect(items.map((item) => [item.id, item.group?.number])).toEqual([
      ['alo-1', 1],
      ['alo-2', 2],
      ['avo-1', 3],
      ['voi-1', 4],
    ])
  })

  it('closes the gap in the other classes when a dog is raised into its own class', () => {
    const result = applyRegistrationGroupMoves(
      [wtRegistration('alo-1', 'ALO', 1), wtRegistration('avo-1', 'AVO', 2), wtRegistration('voi-1', 'VOI', 3)],
      [{ group: { date: '2021-02-10' as const, key: '2021-02-10-kp', time: 'kp' }, id: 'alo-1' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => [item.id, item.group?.key, item.group?.number])).toEqual([
      ['avo-1', 'reserve', 1],
      ['voi-1', 'reserve', 2],
      ['alo-1', '2021-02-10-kp', 1],
    ])
  })
})

describe('moveStartGroups, on a change of class (KOE-1781)', () => {
  const first = { date: '2026-09-12' as const, key: '2026-09-12-ap', time: 'ap' as const }
  const second = { date: '2026-09-13' as const, key: '2026-09-13-ip', time: 'ip' as const }
  const numbered = (id: string, group: RegistrationGroupMove['group'], number: number): JsonRegistration => ({
    ...registration(id, 1),
    group: { ...group, number: 1 },
    startGroup: { ...group, number },
  })
  const inClass = (dog: JsonRegistration, cls: JsonRegistration['class']): JsonRegistration => ({ ...dog, class: cls })
  const cancelled = (dog: JsonRegistration): JsonRegistration => ({
    ...dog,
    cancelled: true,
    group: { key: GROUP_KEY_CANCELLED, number: 1 },
  })
  const dog = numbered('b', first, 7)
  /** Where each dog's number is after the dogs change to the classes given, by the dog. */
  const placementsAfter = (source: JsonRegistration[], classes: Record<string, JsonRegistration['class']>) => {
    const items = source.map((item) => (item.id in classes ? inClass(item, classes[item.id]) : { ...item }))
    moveStartGroups(source, items)
    return Object.fromEntries(items.map(({ id, startGroup }) => [id, startGroup]))
  }

  it.each([
    ['nobody has', []],
    ['only a cancelled dog has', [inClass(cancelled(numbered('x', first, 8)), 'AVO')]],
    ['only a dog of another day has', [inClass(numbered('x', second, 8), 'AVO')]],
    ['only the class it leaves has', [numbered('x', first, 8)]],
  ])('releases the number when the new class has none on the day: %s one', (_case, others) => {
    expect(placementsAfter([dog, ...others], { b: 'AVO' }).b).toBeUndefined()
  })

  it('leaves the number where it was when the new class has numbers on the day', () => {
    expect(placementsAfter([dog, inClass(numbered('x', first, 8), 'AVO')], { b: 'AVO' }).b).toBe(dog.startGroup)
  })

  it('releases the numbers of two dogs that change classes with each other', () => {
    const source = [dog, inClass(numbered('x', first, 8), 'AVO')]

    expect(placementsAfter(source, { b: 'AVO', x: 'ALO' })).toEqual({ b: undefined, x: undefined })
  })

  it("settles a cancelled dog's number by the day of the number, and keeps its placement", () => {
    const holder = (group: RegistrationGroupMove['group']) => inClass(numbered('x', group, 8), 'AVO')

    expect(placementsAfter([cancelled(dog)], { b: 'AVO' }).b).toBeUndefined()
    expect(placementsAfter([cancelled(dog), holder(second)], { b: 'AVO' }).b).toBeUndefined()
    expect(placementsAfter([cancelled(dog), holder(first)], { b: 'AVO' }).b).toEqual({ ...first, number: 7 })
  })

  it('goes by the day the dog is on, also when it moved there before numbers went along', () => {
    const movedEarlier = { ...dog, group: { ...second, number: 1 } }
    const holder = (group: RegistrationGroupMove['group']) => inClass(numbered('x', group, 8), 'AVO')

    expect(placementsAfter([movedEarlier, holder(first)], { b: 'AVO' }).b).toBeUndefined()
    expect(placementsAfter([movedEarlier, holder(second)], { b: 'AVO' }).b).toEqual({ ...second, number: 7 })
  })

  it('reads a missing class and a null one as the same', () => {
    // Not a change of class, so the only number of the day stays.
    expect(placementsAfter([inClass(dog, undefined)], { b: null }).b).toEqual({ ...first, number: 7 })
    // And a holder of the class the dog comes to.
    const holder = inClass(numbered('x', first, 8), undefined)
    expect(placementsAfter([dog, holder], { b: null }).b).toEqual({ ...first, number: 7 })
  })

  it('gives no number to a dog without one', () => {
    const source = [{ ...dog, startGroup: undefined }, inClass(numbered('x', first, 8), 'AVO')]

    expect(placementsAfter(source, { b: 'AVO' }).b).toBeUndefined()
  })
})

describe('getDrawnNumberDays', () => {
  const numbered = (id: string, date: DayKey, cancelled = false): JsonRegistration => ({
    ...registration(id, 1),
    cancelled,
    startGroup: { date, key: `${date}-ap`, number: 3, time: 'ap' },
  })

  it('is empty while no number has been entered', () => {
    expect(getDrawnNumberDays([registration('a', 1), registration('b', 2)])).toEqual(new Set())
  })

  it('has the days on which a dog that takes part holds a number', () => {
    expect(getDrawnNumberDays([numbered('a', '2026-08-01'), numbered('b', '2026-08-02', true)])).toEqual(
      new Set(['2026-08-01'])
    )
  })
})

describe('normalizeRegistrationGroups', () => {
  it('uses the same missing-number ordering as move normalization', () => {
    const source = [
      registration('numbered', 1000),
      { ...registration('unassigned', 1), group: { key: 'reserve' } as JsonRegistration['group'] },
    ]

    const normalized = normalizeRegistrationGroups(source, NOWT)
    const moved = applyRegistrationGroupMoves(
      [
        registration('numbered', 1000),
        { ...registration('unassigned', 1), group: { key: 'reserve' } as JsonRegistration['group'] },
      ],
      [{ group: { key: 'reserve' }, id: 'numbered' }],
      NOWT
    ).items

    expect(normalized.map((item) => item.id)).toEqual(['numbered', 'unassigned'])
    expect(moved.map((item) => item.id)).toEqual(['numbered', 'unassigned'])
  })
})

// A start copied by an older CopyEventFunction carries the key of the UTC day: the midnight of
// 15.8. in Helsinki is 14.8. 21:00 UTC, so it was stored as '2026-08-14-ap' while the group view
// (eventRegistrationDateKey) names the group '2026-08-15-ap' (KOE-1541).
describe('a start stored with the UTC day key', () => {
  const HELSINKI_KEY = '2026-08-15-ap'
  const HELSINKI_GROUP = { date: legacyDayValue('2026-08-14T21:00:00.000Z'), key: HELSINKI_KEY, time: 'ap' as const }

  const start = (
    id: string,
    number: number,
    key = '2026-08-14-ap',
    date = legacyDayValue('2026-08-14T21:00:00.000Z')
  ) => ({
    ...registration(id, number),
    group: { date, key, number, time: 'ap' as const },
  })
  const reserve = (id: string) => registration(id, 1)

  it('accepts a start with the UTC key as the anchor of a move', () => {
    const result = applyRegistrationGroupMoves(
      [start('a', 1), start('b', 2, HELSINKI_KEY), reserve('c')],
      [{ beforeId: 'a', group: HELSINKI_GROUP, id: 'c' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['c', 1],
      ['a', 2],
      ['b', 3],
    ])
  })

  it('accepts a payload that still names the UTC day (a cached client)', () => {
    const result = applyRegistrationGroupMoves(
      [start('a', 1), start('b', 2), reserve('c')],
      [{ beforeId: 'b', group: { ...HELSINKI_GROUP, key: '2026-08-14-ap' }, id: 'c' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => item.id)).toEqual(['a', 'c', 'b'])
    expect(result.items.every((item) => item.group?.key === HELSINKI_KEY)).toBe(true)
  })

  it('puts a dog moved to the end of the group last, after the UTC-keyed starts', () => {
    const result = applyRegistrationGroupMoves(
      [start('a', 1), start('b', 2), reserve('c')],
      [{ group: HELSINKI_GROUP, id: 'c' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
  })

  it('moves a UTC-keyed start before another start of its group', () => {
    const result = applyRegistrationGroupMoves(
      [start('a', 1), start('b', 2), start('c', 3)],
      [{ beforeId: 'a', group: HELSINKI_GROUP, id: 'c' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => item.id)).toEqual(['c', 'a', 'b'])
  })

  it('treats two instants of the same Helsinki day and time as one group', () => {
    const result = applyRegistrationGroupMoves(
      [start('a', 1), start('b', 2, HELSINKI_KEY, legacyDayValue('2026-08-15T00:00:00.000Z')), reserve('c')],
      [{ group: HELSINKI_GROUP, id: 'c' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => [item.id, item.group?.number])).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ])
  })

  it('accepts as the anchor a start whose date is another instant of the same day', () => {
    const result = applyRegistrationGroupMoves(
      [start('a', 1), start('b', 2, HELSINKI_KEY, legacyDayValue('2026-08-15T00:00:00.000Z')), reserve('c')],
      [{ beforeId: 'b', group: HELSINKI_GROUP, id: 'c' }],
      NOWT
    )

    expect(result.invalid).toEqual([])
    expect(result.items.map((item) => item.id)).toEqual(['a', 'c', 'b'])
  })

  it('still rejects an anchor of another time on the same day', () => {
    const other = {
      ...start('x', 1),
      group: { date: HELSINKI_GROUP.date, key: HELSINKI_KEY, number: 1, time: 'ip' as const },
    }
    const move = { beforeId: 'x', group: HELSINKI_GROUP, id: 'c' }

    expect(applyRegistrationGroupMoves([other, reserve('c')], [move], NOWT).invalid).toEqual([move])
  })

  it('has its key respelled by normalization, keeping the order and numbers', () => {
    const normalized = normalizeRegistrationGroups([start('a', 1), start('b', 2)], NOWT)

    expect(normalized.map((item) => [item.id, item.group?.key, item.group?.number])).toEqual([
      ['a', HELSINKI_KEY, 1],
      ['b', HELSINKI_KEY, 2],
    ])
  })

  it('keeps the key of a start without a time, and a cancelled entry in the cancelled group', () => {
    const noTime = {
      ...registration('n', 1),
      group: { date: legacyDayValue('2026-08-14T21:00:00.000Z'), key: 'x-key', number: 1 },
    }
    const cancelled = { ...start('k', 1), cancelled: true }

    const normalized = normalizeRegistrationGroups([noTime, cancelled], NOWT)

    expect(normalized.find((item) => item.id === 'n')?.group?.key).toBe('x-key')
    expect(normalized.find((item) => item.id === 'k')?.group?.key).toBe(GROUP_KEY_CANCELLED)
  })
})

// KOE-1722: the one rule the class view, the teams page and PutRegistrationGroups hold a move to.
describe('groupMoveError', () => {
  const now = new Date('2026-08-01T10:00:00+03:00')
  const ahead = { endDate: '2026-08-10' as const, startDate: '2026-08-10' as const }
  const over = { endDate: '2026-07-01' as const, startDate: '2026-07-01' as const }
  const participants = '2026-08-10-ap'

  it('lets a dog move either way before the picking', () => {
    expect(groupMoveError(ahead, 'confirmed', participants, 'reserve', now)).toBeUndefined()
    expect(groupMoveError(ahead, 'confirmed', 'reserve', participants, now)).toBeUndefined()
  })

  it.each(['picked', 'invited'] as const)('keeps a participant from the reserve list once the class is %s', (state) => {
    expect(groupMoveError(ahead, state, participants, 'reserve', now)).toBe('reserveAfterPicking')
    expect(groupMoveError(ahead, state, 'reserve', participants, now)).toBeUndefined()
    expect(groupMoveError(ahead, state, 'cancelled', 'reserve', now)).toBeUndefined()
  })

  it('moves nothing once the trial is over or the class is judged', () => {
    expect(groupMoveError(over, 'confirmed', 'reserve', participants, now)).toBe('closed')
    expect(groupMoveError(ahead, 'ended', 'reserve', participants, now)).toBe('closed')
  })
})
