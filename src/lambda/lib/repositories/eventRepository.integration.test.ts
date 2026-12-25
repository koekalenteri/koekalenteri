import { storedEvent, uniqueId } from '../../test-utils/integration'
import CustomDynamoClient from '../../utils/CustomDynamoClient'
import {
  findEventCopy,
  readEvent,
  readLiveEvent,
  writeEventClassFields,
  writeStartListHiddenIfUnset,
} from './eventRepository'

/**
 * A deleted event keeps its row, with `deletedAt`: the admin readers still read it, the public ones
 * get no event (KOE-1586).
 */
describe('readLiveEvent against DynamoDB-local', () => {
  const client = new CustomDynamoClient('EventTable')

  it('reads a live event as stored', async () => {
    const live = storedEvent()
    await client.write(live)

    await expect(readLiveEvent(live.id, true)).resolves.toEqual(live)
  })

  it('answers a deleted event as no event, while readEvent still reads its row', async () => {
    const deleted = storedEvent({ deletedAt: new Date().toISOString(), deletedBy: 'secretary' })
    await client.write(deleted)

    await expect(readLiveEvent(deleted.id, true)).resolves.toBeUndefined()
    await expect(readEvent(deleted.id, true)).resolves.toEqual(deleted)
  })

  it('answers an id with no row as no event', async () => {
    await expect(readLiveEvent(uniqueId('event'), true)).resolves.toBeUndefined()
  })
})

/**
 * An event copied from another environment holds `copiedFrom` (KOE-1471); a second copy of the same
 * source is refused while a live copy exists (KOE-1639).
 */
describe('findEventCopy against DynamoDB-local', () => {
  const client = new CustomDynamoClient('EventTable')
  const copiedFrom = (stage: string, eventId: string) => ({ at: new Date().toISOString(), by: 'Admin', eventId, stage })

  it('finds the live copy of the source and none of the others', async () => {
    const sourceId = uniqueId('source')
    const live = storedEvent({ copiedFrom: copiedFrom('prod', sourceId), name: '[Kopio: prod] Live' })
    const deleted = storedEvent({
      copiedFrom: copiedFrom('prod', sourceId),
      deletedAt: new Date().toISOString(),
      deletedBy: 'admin',
    })
    const otherStage = storedEvent({ copiedFrom: copiedFrom('test', sourceId) })
    const otherEvent = storedEvent({ copiedFrom: copiedFrom('prod', uniqueId('source')) })
    for (const row of [live, deleted, otherStage, otherEvent]) await client.write(row)

    await expect(findEventCopy({ eventId: sourceId, stage: 'prod' })).resolves.toEqual({
      id: live.id,
      name: '[Kopio: prod] Live',
    })
  })

  it('finds nothing once the only copy is deleted', async () => {
    const sourceId = uniqueId('source')
    await client.write(
      storedEvent({ copiedFrom: copiedFrom('dev', sourceId), deletedAt: new Date().toISOString(), deletedBy: 'admin' })
    )

    await expect(findEventCopy({ eventId: sourceId, stage: 'dev' })).resolves.toBeUndefined()
  })
})

/** The conditions of the path writes, as the database reads them (KOE-1521). */
describe('writeEventClassFields against DynamoDB-local', () => {
  const client = new CustomDynamoClient('EventTable')
  const refused = { name: 'ConditionalCheckFailedException' }

  const seed = async () => {
    const event = storedEvent()
    event.classes = event.classes.map((item) => ({ ...item, state: item.class === 'ALO' ? 'picked' : undefined }))
    // As stored: the row has no attribute for the class without a state.
    const row: typeof event = JSON.parse(JSON.stringify(event))
    await client.write(row)
    return row
  }

  const inviteBoth = {
    classes: [
      { index: 0, set: { state: 'invited' as const } },
      { index: 1, set: { state: 'invited' as const } },
    ],
    event: { state: 'invited' as const },
  }

  it('changes the named fields and nothing else of the row', async () => {
    const row = await seed()

    const written = await writeEventClassFields(row, inviteBoth)

    await expect(readEvent(row.id, true)).resolves.toEqual(written)
    expect(written).toEqual({
      ...row,
      classes: row.classes.map((item) => ({ ...item, state: 'invited' })),
      state: 'invited',
      updatedAt: expect.any(String),
    })
  })

  it.each([
    ['changed places', { 'classes.0.class': 'AVO', 'classes.1.class': 'ALO' }],
    ['were taken away', { classes: [] }],
    ['got a state meanwhile', { 'classes.1.state': 'started' }],
    ['belong to an event cancelled meanwhile', { state: 'cancelled' }],
  ])('refuses the write when the classes %s', async (_what, set) => {
    const row = await seed()
    await client.update({ id: row.id }, { set })
    const moved = await readEvent(row.id, true)

    await expect(writeEventClassFields(row, inviteBoth)).rejects.toMatchObject(refused)

    await expect(readEvent(row.id, true)).resolves.toEqual(moved)
  })

  it('never writes a stub row for an event that is gone', async () => {
    const gone = storedEvent()

    await expect(writeEventClassFields(gone, { classes: [], event: { entries: 1 } })).rejects.toMatchObject(refused)

    await expect(readEvent(gone.id, true)).resolves.toBeUndefined()
  })

  it('hides a start list without a flag, and leaves one that has it', async () => {
    const row = await seed()

    await writeStartListHiddenIfUnset(row.id)
    await expect(readEvent(row.id, true)).resolves.toMatchObject({ startListPublished: false })

    await client.update({ id: row.id }, { set: { startListPublished: { ALO: true } } })
    await expect(writeStartListHiddenIfUnset(row.id)).rejects.toMatchObject(refused)
    await expect(readEvent(row.id, true)).resolves.toMatchObject({ startListPublished: { ALO: true } })
  })
})
