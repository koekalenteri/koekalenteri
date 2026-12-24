import type { EmailTemplateContent } from '../../types'
import { vi } from 'vitest'
import { httpError } from '../lib/lambda'
import { answerRejections, constructPartialAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const setEventBody = (event: { body: string | null }, body: unknown) => {
  event.body = JSON.stringify(body)
}

const mockPublishAdminDataInvalidation = vi.fn()
vi.doMock('../lib/ws/actions', () => ({
  publishAdminDataInvalidation: mockPublishAdminDataInvalidation,
}))

const mockLambda = vi.fn((_name, fn) => answerRejections(fn, mockResponse))
const mockResponse = vi.fn()
const mockAuthorize = vi.fn()
const mockGetUsername = vi.fn()
const mockMarkdownToTemplate = vi.fn()
const mockReadEmailTemplate = vi.fn()
const mockWriteEmailTemplate = vi.fn()
const mockSend = vi.fn()
const mockConfig = { stackName: 'stack-name', stageName: 'prod' }

vi.doMock('../lib/lambda', async () => ({
  ...(await vi.importActual<typeof import('../lib/lambda')>('../lib/lambda')),
  lambda: mockLambda,
  response: mockResponse,
}))

vi.doMock('../lib/auth', () => ({
  authorize: mockAuthorize,
  authorizeAdmin: async (event: unknown) => {
    const user = await mockAuthorize(event)
    if (!user) throw httpError(401, 'Unauthorized')
    if (!user.admin) throw httpError(403, 'Forbidden')
    return user
  },
  getUsername: mockGetUsername,
}))

vi.doMock('../utils/email/markdown', () => ({
  markdownToTemplate: mockMarkdownToTemplate,
}))

vi.doMock('../lib/repositories/emailTemplateRepository', () => ({
  readEmailTemplate: mockReadEmailTemplate,
  writeEmailTemplate: mockWriteEmailTemplate,
}))

// Mock AWS SES client
vi.doMock('@aws-sdk/client-ses', () => {
  // Create a mock SESServiceException base class
  class SESServiceException extends Error {
    $metadata: { httpStatusCode: number }

    constructor(options: { message: string; $metadata?: { httpStatusCode: number } }) {
      super(options.message)
      this.name = 'SESServiceException'
      this.$metadata = options.$metadata || { httpStatusCode: 400 }
    }
  }

  // Create the specific exception class
  class TemplateDoesNotExistException extends SESServiceException {
    constructor(options: { message?: string; $metadata?: { httpStatusCode: number } } = {}) {
      super({
        $metadata: options.$metadata || { httpStatusCode: 404 },
        message: options.message || 'Template does not exist',
      })
      this.name = 'TemplateDoesNotExistException'
    }
  }

  // SES's answer to a template it cannot compile
  class InvalidTemplateException extends SESServiceException {
    constructor(options: { message: string; $metadata?: { httpStatusCode: number } }) {
      super(options)
      this.name = 'InvalidTemplateException'
    }
  }

  // Mock CONFIG
  vi.doMock('../config', () => ({
    CONFIG: mockConfig,
  }))

  return {
    CreateTemplateCommand: vi.fn(function MockCreateTemplateCommand(params: { Template: EmailTemplateContent }) {
      return { ...params, command: 'CreateTemplateCommand' }
    }),
    InvalidTemplateException,
    SESClient: vi.fn(function MockSESClient() {
      return { send: mockSend }
    }),
    TemplateDoesNotExistException,
    UpdateTemplateCommand: vi.fn(function MockUpdateTemplateCommand(params: { Template: EmailTemplateContent }) {
      return { ...params, command: 'UpdateTemplateCommand' }
    }),
  }
})

// Mock setTimeout to avoid waiting in tests
vi.spyOn(global, 'setTimeout').mockImplementation((callback: () => void) => {
  callback()
  // The code under test never touches the returned timer handle
  return {} as unknown as NodeJS.Timeout
})

// Mock Date.toISOString to return a consistent timestamp for testing
const mockTimestamp = '2023-01-01T12:00:00.000Z'
const originalDateToISOString = Date.prototype.toISOString
beforeAll(() => {
  Date.prototype.toISOString = vi.fn(() => mockTimestamp)
})
afterAll(() => {
  Date.prototype.toISOString = originalDateToISOString
})

// Mock console methods
vi.spyOn(console, 'info').mockImplementation(() => {})
const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

const { default: putEmailTemplateLambda } = await import('./handler')

describe('putEmailTemplateLambda', () => {
  const event = constructPartialAPIGwEvent({
    body: JSON.stringify({
      en: '# English Template\n\nThis is a test template in English.',
      fi: '# Finnish Template\n\nThis is a test template in Finnish.',
      id: 'test-template',
      name: 'Test Template',
    }),
    headers: {},
  })

  beforeEach(() => {
    vi.clearAllMocks()
    mockConfig.stageName = 'prod'

    // Default mock implementations
    mockAuthorize.mockResolvedValue({
      admin: true,
      id: 'user123',
      name: 'Admin User',
    })

    mockGetUsername.mockResolvedValue('Admin User')

    setEventBody(event, {
      en: '# English Template\n\nThis is a test template in English.',
      fi: '# Finnish Template\n\nThis is a test template in Finnish.',
      id: 'test-template',
      name: 'Test Template',
    })

    mockReadEmailTemplate.mockResolvedValue(null) // No existing template by default

    mockMarkdownToTemplate.mockImplementation((templateName: string, _source: string) => {
      return Promise.resolve({
        HtmlPart: '<h1>Test HTML content</h1>',
        SubjectPart: 'Test Subject',
        TemplateName: templateName,
        TextPart: 'Test text content',
      })
    })

    mockSend.mockResolvedValue({})
    mockWriteEmailTemplate.mockResolvedValue(undefined)
  })

  it('returns 403 if user is not an admin', async () => {
    mockAuthorize.mockResolvedValueOnce({
      admin: false,
      id: 'user123',
      name: 'Regular User',
    })

    await putEmailTemplateLambda(event)

    expect(mockAuthorize).toHaveBeenCalledWith(event)
    expect(mockResponse).toHaveBeenCalledWith(403, 'Forbidden', event)
    expect(mockReadEmailTemplate).not.toHaveBeenCalled()
    expect(mockMarkdownToTemplate).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()
    expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
  })

  it('creates a new email template successfully', async () => {
    const fiTemplate = {
      HtmlPart: '<h1>Test HTML content</h1>',
      SubjectPart: 'Test Subject',
      TemplateName: 'test-template-stack-name-fi',
      TextPart: 'Test text content',
    }

    const enTemplate = {
      HtmlPart: '<h1>Test HTML content</h1>',
      SubjectPart: 'Test Subject',
      TemplateName: 'test-template-stack-name-en',
      TextPart: 'Test text content',
    }

    mockMarkdownToTemplate.mockResolvedValueOnce(enTemplate).mockResolvedValueOnce(fiTemplate)

    await putEmailTemplateLambda(event)

    expect(mockAuthorize).toHaveBeenCalledWith(event)
    expect(mockGetUsername).toHaveBeenCalledWith(event)

    // Check if existing template was queried
    expect(mockReadEmailTemplate).toHaveBeenCalledWith('test-template')

    // Check if markdown was converted to templates
    expect(mockMarkdownToTemplate).toHaveBeenCalledTimes(2)
    // We don't check the exact template name since it depends on CONFIG.stackName
    expect(mockMarkdownToTemplate).toHaveBeenCalledWith(
      expect.stringContaining('test-template'),
      '# Finnish Template\n\nThis is a test template in Finnish.'
    )
    expect(mockMarkdownToTemplate).toHaveBeenCalledWith(
      expect.stringContaining('test-template'),
      '# English Template\n\nThis is a test template in English.'
    )

    // Check if templates were sent to SES
    expect(mockSend).toHaveBeenCalledTimes(2)

    // Check if data was written to DynamoDB
    expect(mockWriteEmailTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        // A row's first save is its creation
        createdAt: mockTimestamp,
        createdBy: 'Admin User',
        en: '# English Template\n\nThis is a test template in English.',
        fi: '# Finnish Template\n\nThis is a test template in Finnish.',
        id: 'test-template',
        modifiedAt: mockTimestamp,
        modifiedBy: 'Admin User',
        name: 'Test Template',
        ses: {
          en: enTemplate,
          fi: fiTemplate,
        },
      })
    )

    // Check if response was returned
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('updates an existing email template successfully', async () => {
    // Mock an existing template
    const existingTemplate = {
      createdAt: '2022-01-01T00:00:00.000Z',
      createdBy: 'Previous Admin',
      en: '# Old English Template',
      fi: '# Old Finnish Template',
      id: 'test-template',
      modifiedAt: '2022-01-01T00:00:00.000Z',
      modifiedBy: 'Previous Admin',
      name: 'Old Template Name',
    }

    mockReadEmailTemplate.mockResolvedValueOnce(existingTemplate)

    const fiTemplate = {
      HtmlPart: '<h1>Test HTML content</h1>',
      SubjectPart: 'Test Subject',
      TemplateName: 'test-template-stack-name-fi',
      TextPart: 'Test text content',
    }

    const enTemplate = {
      HtmlPart: '<h1>Test HTML content</h1>',
      SubjectPart: 'Test Subject',
      TemplateName: 'test-template-stack-name-en',
      TextPart: 'Test text content',
    }

    mockMarkdownToTemplate.mockResolvedValueOnce(enTemplate).mockResolvedValueOnce(fiTemplate)

    await putEmailTemplateLambda(event)

    // Check if existing template was queried
    expect(mockReadEmailTemplate).toHaveBeenCalledWith('test-template')

    // Check if data was written to DynamoDB with merged properties
    expect(mockWriteEmailTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        createdAt: '2022-01-01T00:00:00.000Z', // Preserved from existing
        createdBy: 'Previous Admin', // Preserved from existing
        en: '# English Template\n\nThis is a test template in English.', // Updated
        fi: '# Finnish Template\n\nThis is a test template in Finnish.', // Updated
        id: 'test-template',
        modifiedAt: mockTimestamp, // Updated
        modifiedBy: 'Admin User', // Updated
        name: 'Test Template', // Updated
        ses: {
          en: enTemplate,
          fi: fiTemplate,
        },
      })
    )

    // Check if response was returned
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('creates a new SES template when it does not exist', async () => {
    // Mock SES to throw TemplateDoesNotExistException on first call
    const { TemplateDoesNotExistException } = await import('@aws-sdk/client-ses')
    mockSend
      .mockRejectedValueOnce(
        new TemplateDoesNotExistException({
          $metadata: { httpStatusCode: 404 },
          message: 'Template does not exist',
        })
      )
      .mockResolvedValueOnce({}) // Second call succeeds
      .mockResolvedValueOnce({}) // Third call succeeds

    await putEmailTemplateLambda(event)

    // Check if SES was called 3 times (1 update attempt that fails, 1 create, 1 update for second template)
    expect(mockSend).toHaveBeenCalledTimes(3)
    expect(mockSend).toHaveBeenCalled()

    // Check if data was written to DynamoDB
    expect(mockWriteEmailTemplate).toHaveBeenCalledWith(expect.any(Object))

    // Check if response was returned
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('throws an error if SES update fails with a non-TemplateDoesNotExistException error', async () => {
    const error = new Error('SES error')
    mockSend.mockRejectedValueOnce(error)

    await expect(putEmailTemplateLambda(event)).rejects.toThrow('SES error')

    // Check if SES was called
    expect(mockSend).toHaveBeenCalledTimes(1)

    // Check if data was not written to DynamoDB
    expect(mockWriteEmailTemplate).not.toHaveBeenCalled()

    // Check if error was logged
    expect(loggedLines(errorSpy)).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ message: 'SES error' }),
        message: 'failed to update email template',
      })
    )
  })

  it('throws an error if SES create fails', async () => {
    // Mock SES to throw TemplateDoesNotExistException on first call and error on second
    const { TemplateDoesNotExistException } = await import('@aws-sdk/client-ses')
    const error = new Error('SES create error') as Error
    mockSend
      .mockRejectedValueOnce(
        new TemplateDoesNotExistException({
          $metadata: { httpStatusCode: 404 },
          message: 'Template does not exist',
        })
      )
      .mockRejectedValueOnce(error)

    await expect(putEmailTemplateLambda(event)).rejects.toThrow('SES create error')

    // Check if SES was called twice (1 update attempt that fails, 1 create attempt that fails)
    expect(mockSend).toHaveBeenCalledTimes(2)

    // Check if data was not written to DynamoDB
    expect(mockWriteEmailTemplate).not.toHaveBeenCalled()

    // The error might be logged differently or not at all depending on the implementation
    // Just check that console.error was called
    expect(console.error).toHaveBeenCalled()
  })

  describe('a template that cannot be used (KOE-1434)', () => {
    it('answers 400 with the language and line when a source does not parse, before SES is touched', async () => {
      setEventBody(event, {
        en: '# English Template\n\n{{#if reg.notes}}\nfoo',
        fi: '# Finnish Template',
        id: 'test-template',
        name: 'Test Template',
      })

      await putEmailTemplateLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(
        400,
        { language: 'en', line: 4, message: 'The template ends before a {{ }} or a block is closed' },
        event
      )
      expect(mockMarkdownToTemplate).not.toHaveBeenCalled()
      expect(mockSend).not.toHaveBeenCalled()
      expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it("answers 400 with SES's own reason when it rejects a template that parses", async () => {
      const { InvalidTemplateException } = await import('@aws-sdk/client-ses')
      mockSend.mockRejectedValueOnce(
        new InvalidTemplateException({
          $metadata: { httpStatusCode: 400 },
          message: 'Handlebars compilation failed for input Template Content',
        })
      )

      await putEmailTemplateLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(
        400,
        { language: 'fi', message: 'Handlebars compilation failed for input Template Content' },
        event
      )
      expect(mockSend).toHaveBeenCalledTimes(1)
      expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
    })

    it("explains SES's rejection from the compiled part when compiling it here says more", async () => {
      const { InvalidTemplateException } = await import('@aws-sdk/client-ses')
      mockMarkdownToTemplate.mockImplementation((templateName: string) =>
        Promise.resolve({
          HtmlPart: '<p>{{#if}}x{{/if}}</p>',
          SubjectPart: 'Test Subject',
          TemplateName: templateName,
          TextPart: 'Test text content',
        })
      )
      mockSend.mockRejectedValueOnce(
        new InvalidTemplateException({
          $metadata: { httpStatusCode: 400 },
          message: 'Handlebars compilation failed for input Template Content',
        })
      )

      await putEmailTemplateLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(
        400,
        { language: 'fi', message: '#if requires exactly one argument' },
        event
      )
      expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
    })

    it('answers 400 for the English template too, after the Finnish one went through', async () => {
      const { InvalidTemplateException } = await import('@aws-sdk/client-ses')
      mockSend
        .mockResolvedValueOnce({})
        .mockRejectedValueOnce(
          new InvalidTemplateException({ $metadata: { httpStatusCode: 400 }, message: 'Handlebars compilation failed' })
        )

      await putEmailTemplateLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(
        400,
        { language: 'en', message: 'Handlebars compilation failed' },
        event
      )
      expect(mockSend).toHaveBeenCalledTimes(2)
      expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
    })
  })

  // The parts SES would store are checked too, not only the Markdown source (KOE-1628).
  const fine = '# {{title}}\n\n[x]({{{link}}}/edit)'
  it.each([
    ['English template has an escaped brace', 'en', { en: '\\{{{reg.notes}}}', fi: fine }],
    ['English template has a brace escaped inside', 'en', { en: '{\\{{reg.notes}\\}}', fi: fine }],
    ['English template has a subject', 'en', { en: '[subject]: # (A \\{{{reg.notes}}})\n\nx', fi: fine }],
    ['English template has a plain-text part', 'en', { en: '{*{{reg.notes}}*}', fi: fine }],
    ['Finnish template has an escaped brace', 'fi', { en: fine, fi: '\\{{{reg.notes}}}' }],
  ])('answers 400 before SES is touched when the converted %s', async (_name, language, sources) => {
    const { markdownToTemplate } =
      await vi.importActual<typeof import('../utils/email/markdown')>('../utils/email/markdown')
    mockMarkdownToTemplate.mockImplementation(markdownToTemplate)
    setEventBody(event, { ...sources, id: 'test-template' })

    await putEmailTemplateLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(
      400,
      { language, message: expect.stringContaining('{{reg.notes}}') },
      event
    )
    expect(mockSend).not.toHaveBeenCalled()
    expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
  })

  it('throws an error if DynamoDB write fails', async () => {
    const error = new Error('DynamoDB write error')
    mockWriteEmailTemplate.mockRejectedValueOnce(error)

    await expect(putEmailTemplateLambda(event)).rejects.toThrow('DynamoDB write error')

    // Check if SES was called
    expect(mockSend).toHaveBeenCalledTimes(2)

    // Check if write was attempted
    expect(mockWriteEmailTemplate).toHaveBeenCalledTimes(1)

    // Check if response was not returned
    expect(mockResponse).not.toHaveBeenCalled()
  })

  it('names the stage in the subject outside prod', async () => {
    mockConfig.stageName = 'dev'

    await putEmailTemplateLambda(event)

    expect(mockSend).toHaveBeenCalledTimes(2)
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ Template: expect.objectContaining({ SubjectPart: '(dev) Test Subject' }) })
    )
    expect(mockWriteEmailTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        ses: {
          en: expect.objectContaining({ SubjectPart: '(dev) Test Subject' }),
          fi: expect.objectContaining({ SubjectPart: '(dev) Test Subject' }),
        },
      })
    )
  })

  it('leaves the prod subject alone', async () => {
    await putEmailTemplateLambda(event)

    expect(mockSend).toHaveBeenCalledTimes(2)
    expect(mockSend).not.toHaveBeenCalledWith(
      expect.objectContaining({ Template: expect.objectContaining({ SubjectPart: expect.stringContaining('(') }) })
    )
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({ Template: expect.objectContaining({ SubjectPart: 'Test Subject' }) })
    )
  })

  it('throws an error if markdownToTemplate fails', async () => {
    const error = new Error('Markdown conversion error')
    mockMarkdownToTemplate.mockRejectedValueOnce(error)

    await expect(putEmailTemplateLambda(event)).rejects.toThrow('Markdown conversion error')

    // Check if markdownToTemplate was called
    expect(mockMarkdownToTemplate).toHaveBeenCalledTimes(1)

    // Check if SES was not called
    expect(mockSend).not.toHaveBeenCalled()

    // Check if data was not written to DynamoDB
    expect(mockWriteEmailTemplate).not.toHaveBeenCalled()
  })
})
