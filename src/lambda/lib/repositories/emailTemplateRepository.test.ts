import type { JsonEmailTemplate } from '../../../types'
import { vi } from 'vitest'

const mockRead = vi.fn()
const mockReadAll = vi.fn()
const mockUpdate = vi.fn()
const mockWrite = vi.fn()
const mockConstructor = vi.fn()

vi.doMock('../../config', () => ({
  CONFIG: { emailTemplateTable: 'email-template-table' },
}))

vi.doMock('../../utils/CustomDynamoClient', () => ({
  default: class MockCustomDynamoClient {
    constructor(table: string) {
      mockConstructor(table)
    }
    read = (...args: unknown[]) => mockRead(...args)
    readAll = (...args: unknown[]) => mockReadAll(...args)
    update = (...args: unknown[]) => mockUpdate(...args)
    write = (...args: unknown[]) => mockWrite(...args)
  },
}))

const { readEmailTemplate, readEmailTemplates, writeEmailTemplate, writeEmailTemplateAsRead, writeNewEmailTemplate } =
  await import('./emailTemplateRepository')

const template: JsonEmailTemplate = {
  createdAt: '2026-10-01T10:00:00.000Z',
  createdBy: 'admin',
  en: 'Hello',
  fi: 'Hei',
  id: 'registration',
  modifiedAt: '2026-10-01T10:00:00.000Z',
  modifiedBy: 'admin',
}

describe('emailTemplateRepository', () => {
  beforeEach(() => {
    mockRead.mockReset()
    mockReadAll.mockReset()
    mockUpdate.mockReset()
    mockWrite.mockReset()
  })

  it('opens its client on the email template table', () => {
    expect(mockConstructor).toHaveBeenCalledWith('email-template-table')
    expect(mockConstructor).toHaveBeenCalledTimes(1)
  })

  it('readEmailTemplates scans the whole table', async () => {
    mockReadAll.mockResolvedValueOnce([template])

    await expect(readEmailTemplates()).resolves.toEqual([template])
    expect(mockReadAll).toHaveBeenCalledWith()
  })

  it('readEmailTemplate reads the template by its id', async () => {
    mockRead.mockResolvedValueOnce(template)

    await expect(readEmailTemplate('registration')).resolves.toEqual(template)
    expect(mockRead).toHaveBeenCalledWith({ id: 'registration' })
  })

  it('readEmailTemplate returns undefined for a template the table does not hold', async () => {
    mockRead.mockResolvedValueOnce(undefined)

    await expect(readEmailTemplate('missing')).resolves.toBeUndefined()
  })

  it('writeEmailTemplate stores the template as given', async () => {
    mockWrite.mockResolvedValueOnce(undefined)

    await expect(writeEmailTemplate(template)).resolves.toBeUndefined()
    expect(mockWrite).toHaveBeenCalledWith(template)
  })

  it('passes a failed write on to the caller', async () => {
    mockWrite.mockRejectedValueOnce(new Error('write failed'))

    await expect(writeEmailTemplate(template)).rejects.toThrow('write failed')
  })

  describe('writeNewEmailTemplate', () => {
    it('stores the template only where the table holds no row for its id', async () => {
      mockWrite.mockResolvedValueOnce(undefined)

      await expect(writeNewEmailTemplate(template)).resolves.toBe(true)
      expect(mockWrite).toHaveBeenCalledWith(template, {
        expression: 'attribute_not_exists(#id)',
        names: { '#id': 'id' },
      })
    })

    it('answers false when a row was already there', async () => {
      mockWrite.mockRejectedValueOnce(
        Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' })
      )

      await expect(writeNewEmailTemplate(template)).resolves.toBe(false)
    })

    it('passes any other failure on to the caller', async () => {
      mockWrite.mockRejectedValueOnce(new Error('write failed'))

      await expect(writeNewEmailTemplate(template)).rejects.toThrow('write failed')
    })
  })

  // The condition runs against DynamoDB-local in emailTemplateRepository.integration.test.ts.
  describe('writeEmailTemplateAsRead', () => {
    it('writes the changes on condition that the row has not been saved since', async () => {
      mockUpdate.mockResolvedValueOnce({})

      await expect(writeEmailTemplateAsRead(template, { fi: 'Moi' })).resolves.toBe(true)
      expect(mockUpdate).toHaveBeenCalledWith({ id: 'registration' }, { set: { fi: 'Moi' } }, undefined, {
        expression: 'attribute_exists(#id) AND #modifiedAt = :foldedFrom',
        names: { '#id': 'id', '#modifiedAt': 'modifiedAt' },
        values: { ':foldedFrom': template.modifiedAt },
      })
    })

    it('answers false when the row was saved meanwhile', async () => {
      mockUpdate.mockRejectedValueOnce(
        Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' })
      )

      await expect(writeEmailTemplateAsRead(template, { fi: 'Moi' })).resolves.toBe(false)
    })

    it('passes any other failure on to the caller', async () => {
      mockUpdate.mockRejectedValueOnce(new Error('write failed'))

      await expect(writeEmailTemplateAsRead(template, { fi: 'Moi' })).rejects.toThrow('write failed')
    })
  })
})
