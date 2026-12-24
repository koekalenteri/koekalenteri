import type { EmailTemplateContent, JsonEmailTemplate } from '../../types'
import { readFileSync } from 'node:fs'
import Handlebars from 'handlebars/dist/cjs/handlebars.js'
import { vi } from 'vitest'
import { findGeneratedTemplateError } from '../../lib/emailTemplate'
import { constructPartialAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'
import { markdownToTemplate } from '../utils/email/markdown'

/** The table, as the repository answers it; a test edits it to play a save made meanwhile. */
const table = new Map<string, JsonEmailTemplate>()
/** The text part of each SES template as last written. */
const sesTexts = new Map<string, string | undefined>()

const mockReadEmailTemplates = vi.fn<() => Promise<JsonEmailTemplate[] | undefined>>()
const mockSend = vi.fn<(command: { Template: EmailTemplateContent }) => Promise<unknown>>()
const mockPublishAdminDataInvalidation = vi.fn()

/** The condition itself is DynamoDB's to judge: emailTemplateRepository.integration.test.ts runs it. */
const mockWriteEmailTemplateAsRead = vi.fn(
  async (read: JsonEmailTemplate, changes: Partial<JsonEmailTemplate>): Promise<boolean> => {
    const stored = table.get(read.id)
    if (!stored || stored.modifiedAt !== read.modifiedAt) return false
    table.set(read.id, { ...stored, ...changes })
    return true
  }
)

vi.doMock('../config', () => ({ CONFIG: { stackName: 'stack', stageName: 'prod' } }))
vi.doMock('../lib/auth', () => ({ authorizeAdmin: async () => ({}), getUsername: async () => 'remover' }))
vi.doMock('../lib/repositories/emailTemplateRepository', () => ({
  readEmailTemplate: async (id: string) => table.get(id),
  readEmailTemplates: mockReadEmailTemplates,
  writeEmailTemplate: async (template: JsonEmailTemplate) => {
    table.set(template.id, template)
  },
  writeEmailTemplateAsRead: mockWriteEmailTemplateAsRead,
  writeNewEmailTemplate: vi.fn(),
}))
vi.doMock('../lib/ws/actions', () => ({ publishAdminDataInvalidation: mockPublishAdminDataInvalidation }))
vi.doMock('@aws-sdk/client-ses', () => {
  const command = () =>
    vi.fn(function MockCommand(input: { Template: EmailTemplateContent }) {
      return input
    })
  return {
    CreateTemplateCommand: command(),
    InvalidTemplateException: class extends Error {},
    SESClient: vi.fn(function MockSESClient() {
      return { send: mockSend }
    }),
    TemplateDoesNotExistException: class extends Error {},
    UpdateTemplateCommand: command(),
  }
})

const { default: seedEmailTemplatesLambda } = await import('./handler')
const { default: putEmailTemplateLambda } = await import('../PutEmailTemplateFunction/handler')

const NOW = '2026-12-28T10:00:00.000Z'
const SAVED = '2024-01-01T00:00:00.000Z'

const seeded: {
  'email-templates-table': { PutRequest: { Item: { en: { S: string }; fi: { S: string }; id: { S: string } } } }[]
} = JSON.parse(readFileSync('_test_data_/emailTemplates.json', 'utf8'))
const registration = seeded['email-templates-table'].find(({ PutRequest }) => PutRequest.Item.id.S === 'registration')
const withRow = { en: registration?.PutRequest.Item.en.S ?? '', fi: registration?.PutRequest.Item.fi.S ?? '' }

/** The same source as it was before anyone wrote the team's row into it. */
const withoutRow = (source: string) => source.replace(/\{\{#if teamName\}\}.*\n\{\{\/if\}\}/, '')
const before = { en: withoutRow(withRow.en), fi: withoutRow(withRow.fi) }

const store = (id: JsonEmailTemplate['id'], text: { en: string; fi: string }, modifiedAt = SAVED) =>
  table.set(id, { ...text, createdAt: SAVED, createdBy: 'someone', id, modifiedAt, modifiedBy: 'someone' })

/** One deploy's run, through the pauses it keeps, and what it answered about the team's row. */
const deploy = async () => {
  const run = seedEmailTemplatesLambda(constructPartialAPIGwEvent({}))
  await vi.runAllTimersAsync()
  const { body, statusCode } = await run
  return { statusCode, teamRows: JSON.parse(body).teamRows }
}

/** One-time step of KOE-1762; goes with teamRow.ts. */
describe('the team row a deploy adds to the stored templates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers({ now: new Date(NOW) })
    table.clear()
    sesTexts.clear()
    mockReadEmailTemplates.mockReset().mockImplementation(async () => [...table.values()])
    mockPublishAdminDataInvalidation.mockReset()
    mockSend.mockReset().mockImplementation(async ({ Template }) => {
      sesTexts.set(Template.TemplateName, Template.TextPart)
      return {}
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('goes before the dog in both languages, in the row and in SES, and the old text is kept', async () => {
    store('registration', before)

    await expect(deploy()).resolves.toEqual({
      statusCode: 200,
      teamRows: {
        added: [
          { id: 'registration', language: 'fi' },
          { id: 'registration', language: 'en' },
        ],
        failed: [],
        noDogRow: [],
      },
    })

    expect(before.fi).not.toContain('teamName')
    // The whole source, so everything around the row is byte for byte as it was.
    expect(table.get('registration')).toEqual({
      ...withRow,
      beforeTeamRow: before,
      createdAt: SAVED,
      createdBy: 'someone',
      id: 'registration',
      modifiedAt: NOW,
      modifiedBy: 'system',
      ses: {
        en: expect.objectContaining({ TemplateName: 'registration-stack-en' }),
        fi: expect.objectContaining({ TemplateName: 'registration-stack-fi' }),
      },
      updatedAt: NOW,
    })
    expect(sesTexts.get('registration-stack-fi')).toContain('{{#if teamName}}Joukkue')
    expect(sesTexts.get('registration-stack-en')).toContain('{{#if teamName}}Team')
    expect(mockPublishAdminDataInvalidation).toHaveBeenCalledWith(['emailTemplates'])
  })

  it('is added to the one language that has the row, and the other is reported', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const en = `${before.en}\nDog :| {{reg.dog.regNo}}`
    store('registration', { en, fi: before.fi })

    const { teamRows } = await deploy()

    expect(teamRows).toEqual({
      added: [{ id: 'registration', language: 'fi' }],
      failed: [],
      noDogRow: [{ id: 'registration', language: 'en' }],
    })
    expect(table.get('registration')).toMatchObject({ beforeTeamRow: { fi: before.fi }, en, fi: withRow.fi })
  })

  it.each([
    [
      'its label as wide as the dog',
      'Koira              :| {{reg.dog.regNo}}',
      '{{#if teamName}}Joukkue            :| {{teamName}}\n{{/if}}Koira              :| {{reg.dog.regNo}}',
    ],
    [
      'no colon where the dog has none',
      'Koira | {{reg.dog.regNo}}',
      '{{#if teamName}}Joukkue| {{teamName}}\n{{/if}}Koira | {{reg.dog.regNo}}',
    ],
    [
      'its condition after the tags before the dog',
      '{{#if reg.class}}Luokka :| {{reg.class}}\n{{/if}}Koira   :| {{reg.dog.regNo}}',
      '{{#if reg.class}}Luokka :| {{reg.class}}\n{{/if}}{{#if teamName}}Joukkue :| {{teamName}}\n{{/if}}Koira   :| {{reg.dog.regNo}}',
    ],
  ])('gets %s, and leaves no empty row without a team', async (_what, rows, expected) => {
    const head = 'otsikko | poistuu\n:-- | ---\n'
    store('picked', { en: '{{teamName}}', fi: `${head}${rows}\nRotu :| {{dogBreed}}` })

    await deploy()

    const fi = table.get('picked')?.fi ?? ''
    expect(fi).toBe(`${head}${expected}\nRotu :| {{dogBreed}}`)
    const template = await markdownToTemplate('picked', fi)
    expect(findGeneratedTemplateError(template)).toBeUndefined()
    const render = (teamName: string) =>
      Handlebars.compile(template.HtmlPart)({
        dogBreed: 'A',
        reg: { class: 'ALO', dog: { regNo: 'FI1/20' } },
        teamName,
      })
    expect(render('Golden Ring')).toContain('<td>Golden Ring</td>')
    const labels = [...render('').matchAll(/<tr>\n<th[^>]*>([^<]*)<\/th>/g)].map(([, label]) => label.trim())
    expect(render('').match(/<tr>/g)).toHaveLength(labels.length)
    expect(labels.map((label) => label.replace(/ *:$/, ''))).toEqual(
      rows.startsWith('{{') ? ['Luokka', 'Koira', 'Rotu'] : ['Koira', 'Rotu']
    )
  })

  it.each([
    ['prose', 'Koira: {{reg.dog.regNo}}'],
    ['a row with another label', 'Koiran nimi :| {{reg.dog.regNo}}'],
    ['a dog row without the number', 'Koira :| {{reg.dog.name}}'],
    ['two dog rows', 'Koira :| {{reg.dog.regNo}}\nKoira :| {{reg.dog.regNo}}'],
    ['a source SES would refuse', '{{#if x}}'],
    ['a row that opens with a separator', '| Koira | {{reg.dog.regNo}} |'],
    ['an English row that opens with a separator', '| Dog | {{reg.dog.regNo}} |', 'en'],
  ])('is not added to %s, and SES is not called', async (_what, source, language = 'fi') => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store('picked', { en: '{{teamName}}', fi: '{{teamName}}', [language]: source })

    const { teamRows } = await deploy()

    const noDogRow = [{ id: 'picked', language }]
    expect(teamRows).toEqual({ added: [], failed: [], noDogRow })
    expect(loggedLines(warnSpy)).toEqual([
      expect.objectContaining({ failed: [], message: 'team row not added to every email template', noDogRow }),
    ])
    expect(table.get('picked')).toMatchObject({ beforeTeamRow: {}, [language]: source })
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('reports a source the content check refuses without quoting it, and goes on to the next template', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store('picked', { en: before.en, fi: `${before.fi}{{#if secretText}}` })
    store('registration', before)

    const { statusCode, teamRows } = await deploy()

    expect(statusCode).toBe(200)
    expect(teamRows.failed).toEqual([{ id: 'picked', reason: 'template refused' }])
    expect(teamRows.added).toHaveLength(2)
    expect(JSON.stringify([teamRows, loggedLines(warnSpy)])).not.toContain('secretText')
    expect(table.get('picked')).not.toHaveProperty('beforeTeamRow')
  })

  it('leaves a mark-only template edited meanwhile to the next deploy, without SES', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    store('access', { en: '# Access', fi: '# Oikeus' })
    mockWriteEmailTemplateAsRead.mockResolvedValueOnce(false)

    const { teamRows } = await deploy()

    expect(teamRows).toEqual({ added: [], failed: [{ id: 'access', reason: 'edited meanwhile' }], noDogRow: [] })
    expect(mockSend).not.toHaveBeenCalled()
  })

  it.each([
    [
      'the table cannot be read',
      () => mockReadEmailTemplates.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('secretText')),
    ],
    ['the version bump fails', () => mockPublishAdminDataInvalidation.mockRejectedValueOnce(new Error('secretText'))],
  ])('does not fail the deploy when %s', async (_what, fail) => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store('registration', before)
    fail()

    const { statusCode, teamRows } = await deploy()

    expect(statusCode).toBe(200)
    expect(teamRows.failed).toEqual([{ reason: 'the step did not finish' }])
    expect(JSON.stringify(loggedLines(warnSpy))).not.toContain('secretText')
  })

  it('leaves a template with the field or without the row as it is, and only marks it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    store('registration', withRow)
    store('access', { en: '# Access', fi: '# Oikeus' })

    const { teamRows } = await deploy()

    expect(teamRows).toEqual({
      added: [],
      failed: [],
      noDogRow: [
        { id: 'access', language: 'fi' },
        { id: 'access', language: 'en' },
      ],
    })
    expect(table.get('registration')).toMatchObject({ ...withRow, beforeTeamRow: {}, modifiedAt: SAVED })
    expect(table.get('access')).toMatchObject({ beforeTeamRow: {}, modifiedBy: 'someone' })
    expect(mockSend).not.toHaveBeenCalled()
    expect(mockPublishAdminDataInvalidation).not.toHaveBeenCalled()
  })

  it('does not come back after someone has removed it on the templates page', async () => {
    store('registration', before)
    await deploy()
    // The browser's copy may be from before the deploy, so the body does not carry the mark.
    const save = putEmailTemplateLambda(
      constructPartialAPIGwEvent({ body: JSON.stringify({ ...before, id: 'registration' }) })
    )
    await vi.runAllTimersAsync()
    expect((await save).statusCode).toBe(200)
    expect(table.get('registration')).toMatchObject({ ...before, modifiedBy: 'remover' })
    expect(sesTexts.get('registration-stack-fi')).not.toContain('teamName')
    mockSend.mockClear()

    const { teamRows } = await deploy()

    expect(teamRows).toEqual({ added: [], failed: [], noDogRow: [] })
    expect(table.get('registration')).toMatchObject(before)
    expect(mockSend).not.toHaveBeenCalled()
  })

  // SES is written before the row, so an edit that wins the row has to win SES too.
  it('gives way to an edit saved meanwhile, in the row and in SES', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const edit = { en: '# Edited', fi: '# Muokattu' }
    store('registration', before)
    setTimeout(() => store('registration', edit, '2026-12-28T10:00:01.500Z'), 1500)

    const { statusCode, teamRows } = await deploy()

    expect(statusCode).toBe(200)
    expect(teamRows).toEqual({ added: [], failed: [{ id: 'registration', reason: 'edited meanwhile' }], noDogRow: [] })
    expect(table.get('registration')).toMatchObject(edit)
    expect(table.get('registration')).not.toHaveProperty('beforeTeamRow')
    expect(sesTexts.get('registration-stack-fi')).toContain('Muokattu')
    expect(sesTexts.get('registration-stack-en')).toContain('Edited')
  })

  it('does not fail the deploy when SES does, and the next deploy tries again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store('registration', before)
    mockSend.mockRejectedValueOnce(new Error('Rate exceeded'))

    const failed = [{ id: 'registration', reason: 'SES or the table failed' }]
    await expect(deploy()).resolves.toEqual({ statusCode: 200, teamRows: { added: [], failed, noDogRow: [] } })
    expect(loggedLines(warnSpy)).toEqual([
      {
        failed,
        level: 'warn',
        message: 'team row not added to every email template',
        noDogRow: [],
        service: 'seedEmailTemplates',
      },
    ])
    expect(table.get('registration')).toMatchObject(before)
    expect(table.get('registration')).not.toHaveProperty('beforeTeamRow')

    await deploy()

    expect(table.get('registration')).toMatchObject(withRow)
  })
})
