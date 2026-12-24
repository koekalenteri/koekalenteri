import type { JsonEmailTemplate } from '../../../types'
import {
  readEmailTemplate,
  writeEmailTemplate,
  writeEmailTemplateAsRead,
  writeNewEmailTemplate,
} from './emailTemplateRepository'

const template = (id: JsonEmailTemplate['id'], fi: string): JsonEmailTemplate => ({
  createdAt: '2026-11-08T10:00:00.000Z',
  createdBy: 'system',
  en: '# Default',
  fi,
  id,
  modifiedAt: '2026-11-08T10:00:00.000Z',
  modifiedBy: 'system',
})

/** The deploy's seeding writes a default only where no row is, and an organizer's row stays (KOE-1363). */
describe('writeNewEmailTemplate against DynamoDB-local', () => {
  it('writes the row of an id the table does not hold', async () => {
    const seeded = template('access', '# Oletus')

    await expect(writeNewEmailTemplate(seeded)).resolves.toBe(true)
    await expect(readEmailTemplate('access')).resolves.toEqual(seeded)
  })

  it('leaves a row the table holds as it is', async () => {
    const edited = { ...template('refund', '# Muokattu'), modifiedBy: 'organizer' }
    await writeEmailTemplate(edited)

    await expect(writeNewEmailTemplate(template('refund', '# Oletus'))).resolves.toBe(false)
    await expect(readEmailTemplate('refund')).resolves.toEqual(edited)
  })
})

/** The one-time team row is written only over the row it was worked out from (KOE-1762). */
describe('writeEmailTemplateAsRead against DynamoDB-local', () => {
  it('writes the changes to a row nobody has saved since, and keeps the rest', async () => {
    const read = template('picked', '# Teksti')
    await writeEmailTemplate(read)
    const changes = { beforeTeamRow: {}, fi: '# Uusi', modifiedAt: '2026-12-28T10:00:00.000Z' }

    await expect(writeEmailTemplateAsRead(read, changes)).resolves.toBe(true)
    await expect(readEmailTemplate('picked')).resolves.toEqual({ ...read, ...changes })
  })

  it('leaves a row saved since as it is', async () => {
    const read = template('reserve', '# Teksti')
    const edited = { ...read, fi: '# Muokattu', modifiedAt: '2026-12-28T10:00:00.000Z' }
    await writeEmailTemplate(edited)

    await expect(writeEmailTemplateAsRead(read, { fi: '# Uusi' })).resolves.toBe(false)
    await expect(readEmailTemplate('reserve')).resolves.toEqual(edited)
  })

  it('writes to a row that has no save time, until it gets one', async () => {
    const saved = template('receipt', '# Teksti')
    const { modifiedAt: _none, ...unstamped } = saved
    const read: JsonEmailTemplate = JSON.parse(JSON.stringify(unstamped))
    await writeEmailTemplate(read)

    await expect(writeEmailTemplateAsRead(read, { beforeTeamRow: {} })).resolves.toBe(true)
    await writeEmailTemplate(saved)
    await expect(writeEmailTemplateAsRead(read, { fi: '# Uusi' })).resolves.toBe(false)
    await expect(readEmailTemplate('receipt')).resolves.toEqual(saved)
  })

  it('writes nothing for a template that is gone', async () => {
    await expect(writeEmailTemplateAsRead(template('invitation', '# Teksti'), { fi: '# Uusi' })).resolves.toBe(false)
    await expect(readEmailTemplate('invitation')).resolves.toBeUndefined()
  })
})
