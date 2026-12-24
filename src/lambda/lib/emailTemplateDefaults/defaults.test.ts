import type { EmailTemplateId } from '../../../types'
import type { EmailTemplateDefaults } from '../emailTemplate'
import { findEmailTemplateError, findGeneratedTemplateError } from '../../../lib/emailTemplate'
import { EMAIL_TEMPLATE_IDS } from '../../../lib/emailTemplateIds'
import { LANGUAGES } from '../../../types'
import { markdownToTemplate } from '../../utils/email/markdown'
import { EMAIL_TEMPLATE_DEFAULTS } from './defaults'

/**
 * The templates whose content lives only in each environment's table: they predate the defaults
 * (KOE-1363), and every environment already holds an edited row for them. Every other id needs a
 * Finnish and an English default, or a deploy leaves it empty. An id leaves this list when it gets
 * its defaults, and none ever joins it.
 */
const LEGACY_IDS: ReadonlySet<EmailTemplateId> = new Set<EmailTemplateId>([
  'access',
  'cancel-early',
  'cancel-picked',
  'cancel-reserve',
  'invitation',
  'message',
  'payment-request',
  'picked',
  'receipt',
  'refund',
  'registration',
  'reserve',
])

/** Why the save would refuse each default: its sources, then the parts generated from them. */
const refusals = async (defaults: EmailTemplateDefaults) => {
  const found = await Promise.all(
    EMAIL_TEMPLATE_IDS.map(async (id) => {
      const source = defaults[id]
      if (!source) return []
      const error = findEmailTemplateError(source)
      if (error) return [{ id, ...error }]
      const generated = await Promise.all(
        LANGUAGES.map(async (language) => {
          const message = findGeneratedTemplateError(await markdownToTemplate(id, source[language]))
          return message ? [{ id, language, message }] : []
        })
      )
      return generated.flat()
    })
  )
  return found.flat()
}

describe('email template defaults', () => {
  it('has a Finnish and an English default for every template id that is not legacy', () => {
    const missing = EMAIL_TEMPLATE_IDS.filter((id) => !LEGACY_IDS.has(id)).flatMap((id) =>
      (['fi', 'en'] as const)
        .filter((language) => !EMAIL_TEMPLATE_DEFAULTS[id]?.[language])
        .map((language) => `${id}.${language}`)
    )
    expect(missing).toEqual([])
  })

  it('holds only defaults the templates page would save', async () => {
    expect(await refusals(EMAIL_TEMPLATE_DEFAULTS)).toEqual([])
  })

  it('would name a default whose source or generated part is refused', async () => {
    const found = await refusals({
      access: { en: '{{link}}', fi: '{{{link}}}' },
      message: { en: 'ok', fi: 'x\n{{{text}}}' },
      refund: { en: '\\{{{text}}}', fi: 'ok' },
    })

    expect(found).toHaveLength(2)
    expect(found).toContainEqual(expect.objectContaining({ id: 'message', language: 'fi', line: 2 }))
    expect(found).toContainEqual({ id: 'refund', language: 'en', message: expect.stringContaining('{{text}}') })
  })

  it('lists as legacy only the ids that have no default', () => {
    expect([...LEGACY_IDS].filter((id) => EMAIL_TEMPLATE_DEFAULTS[id])).toEqual([])
  })
})
