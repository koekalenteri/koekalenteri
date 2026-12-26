import type { ClassKey, ConfirmedEvent, DayKey, Registration, Settlement } from '../types'
import { formatDate } from '../i18n/dates'

export type InvitationAttachmentItem = Pick<ConfirmedEvent | Registration, 'eventType' | 'invitationAttachment'> & {
  class?: ClassKey | null
  dates?: Array<{ date: DayKey }>
  startDate?: DayKey
}

export const invitationAttachmentFileName = (item: InvitationAttachmentItem): string => {
  const date = item.dates?.[0]?.date ?? item.startDate
  const parts = ['koekutsu', date ? formatDate(date, 'yyyyMMdd') : '', item.eventType, item.class].filter(Boolean)

  return `${parts.join('-')}.pdf`
}

export const startListFileName = (item: Pick<ConfirmedEvent, 'eventType' | 'startDate'>): string => {
  const parts = ['starttilista', formatDate(item.startDate, 'yyyyMMdd'), item.eventType].filter(Boolean)

  return `${parts.join('-')}.xlsx`
}

export const eventBreakdownFileName = (year: number): string => `kokeet-${year}.xlsx`
export const eventClassStatsFileName = (season: number): string => `kokeet-luokittain-${season}.xlsx`

export const eventPaymentReportFileName = (item: Pick<ConfirmedEvent, 'eventType' | 'startDate'>): string =>
  `${['maksut', formatDate(item.startDate, 'yyyyMMdd'), item.eventType].filter(Boolean).join('-')}.xlsx`

/** The letters and digits of a text; the rest a file name may refuse. */
const fileNameWords = (text: string): string[] => text.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? []

const organizerFileName = (content: string, organizerName: string, time: string, reference = ''): string =>
  `${[content, ...fileNameWords(organizerName), time, ...fileNameWords(reference)].join('-')}.xlsx`

/** `month` is `yyyy-MM`. */
export const paymentReportFileName = (organizerName: string, month: string): string =>
  organizerFileName('maksut', organizerName, month)

/**
 * Named by the day the settlement was paid, or was made when that is not known, and by its reference: two
 * may be paid on the same day.
 */
export const settlementReportFileName = (
  organizerName: string,
  { createdAt, settledAt, settlementReference }: Pick<Settlement, 'createdAt' | 'settledAt' | 'settlementReference'>
): string =>
  organizerFileName(
    'tilitys',
    organizerName,
    formatDate(settledAt ?? createdAt, 'yyyy-MM-dd'),
    settlementReference ?? ''
  )
