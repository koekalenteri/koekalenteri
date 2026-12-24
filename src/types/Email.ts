import type { DbRecord, JsonDbRecord } from './Database'
import type { ContactInfo } from './Event'
import type { Language } from './index'

/** SES-compatible template content, mirrored here so the shared types do not depend on @aws-sdk/client-ses. */
export interface EmailTemplateContent {
  HtmlPart?: string
  SubjectPart?: string
  TemplateName: string
  TextPart?: string
}

export type EmailTemplateId =
  | 'registration'
  | 'receipt'
  | 'picked'
  | 'reserve'
  | 'invitation'
  | 'message'
  | 'payment-request'
  | 'access'
  | 'refund'
  | 'cancel-early'
  | 'cancel-picked'
  | 'cancel-reserve'

export interface EmailTemplate extends DbRecord {
  id: EmailTemplateId
  fi: string
  en: string
  ses?: {
    fi: EmailTemplateContent
    en: EmailTemplateContent
  }
  /**
   * The mark that a deploy has handled the team's row (KOE-1762), holding the source from before it
   * in each language that got the row. Goes with SeedEmailTemplatesFunction/teamRow.ts.
   */
  beforeTeamRow?: Partial<Record<Language, string>>
}

export type JsonEmailTemplate = Omit<EmailTemplate, keyof DbRecord> & JsonDbRecord

/**
 * Where Handlebars gave up on a template's source, or what in it a template may not use. `line` is
 * 1-based. `column` and `endColumn` are 0-based offsets on that line and present only when they are
 * known (a mismatched block, a refused field or block); a parse error names the line alone, and the
 * lexer's caret is not to be trusted past a line's first twenty characters.
 */
export interface TemplateError {
  line: number
  column?: number
  endColumn?: number
  message: string
}

/**
 * Why a template could not be saved, as the editor shows it: the server answers a 400 with this
 * body, naming the language it stopped on, and the client builds the same shape for a failure it
 * found itself or one it could only name.
 */
export interface EmailTemplateError extends Partial<TemplateError> {
  language?: Language
  message: string
}

export interface RegistrationMessage {
  template: EmailTemplateId
  eventId: string
  contactInfo: Partial<ContactInfo> | undefined
  registrationIds: string[]
  text: string
}

export interface JsonEmailSuppression {
  email: string
  eventId: string
  reason?: string
  registrationId: string
  status: 'bounce' | 'complaint'
  template?: EmailTemplateId
  updatedAt: string
}
