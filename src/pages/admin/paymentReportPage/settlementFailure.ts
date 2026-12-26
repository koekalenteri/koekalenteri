import type { TFunction } from 'i18next'
import { APIError } from '@/api/http'
import { isObject } from '@/lib/utils'

/** The seconds Paytrail asks to wait, when the refusal tells them. */
const retryAfterOf = ({ body }: APIError): number | undefined => {
  const seconds = isObject(body) ? body.retryAfter : undefined
  return typeof seconds === 'number' && seconds > 0 ? Math.ceil(seconds) : undefined
}

const tooManyRequestsText = (seconds: number | undefined, t: TFunction<'translation'>): string => {
  if (seconds === undefined) return t('paymentReport.settlement.failed.tooMany')
  return seconds < 60
    ? t('paymentReport.settlement.failed.tooManySeconds', { count: seconds })
    : t('paymentReport.settlement.failed.tooManyMinutes', { count: Math.ceil(seconds / 60) })
}

/** Whether the club has no Paytrail account to ask of. */
export const isWithoutAccount = (error: unknown): boolean => error instanceof APIError && error.status === 412

/** What the reader is told of a failed call for settlements; `otherwise` when nothing more is known of it. */
export const settlementFailureText = (error: unknown, otherwise: string, t: TFunction<'translation'>): string => {
  if (isWithoutAccount(error)) return t('paymentReport.settlement.failed.noAccount')
  if (error instanceof APIError && error.status === 429) return tooManyRequestsText(retryAfterOf(error), t)
  return otherwise
}
