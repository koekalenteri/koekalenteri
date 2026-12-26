import type { PaymentReportRow } from '@/types'
import { useTranslation } from 'react-i18next'
import { paymentReportTotals } from '@/lib/paymentReport'
import TotalsTable from './TotalsTable'

interface Props {
  readonly rows: readonly PaymentReportRow[]
  readonly title: string
}

/** The report's sums. The handling fees kept come after the net, which does not hold them. */
export default function PaymentReportTotals({ rows, title }: Props) {
  const { t } = useTranslation()
  const { handlingCost, net, payments, refunds } = paymentReportTotals(rows)
  const lines = [
    { cents: payments.amount, count: payments.count, name: t('paymentReport.totals.payments') },
    // Taken from zero, so that a report without refunds does not read -0,00 €.
    { cents: 0 - refunds.amount, count: refunds.count, name: t('paymentReport.totals.refunds') },
    { bold: true, cents: net, name: t('paymentReport.totals.net') },
    { cents: handlingCost, name: t('paymentReport.totals.handlingCost') },
  ]

  return <TotalsTable lines={lines} title={title} />
}
