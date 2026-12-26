import type { Organizer } from '@/types'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { paymentReportFileName } from '@/lib/fileName'
import PaymentReportStatus from './PaymentReportStatus'
import PaymentReportView from './PaymentReportView'
import { usePaymentReport } from './usePaymentReport'

interface Props {
  /** `yyyy-MM`, when one that can be reported is chosen. */
  readonly month?: string
  readonly organizer?: Pick<Organizer, 'id' | 'name'>
}

/** A club's report of one calendar month. */
export default function MonthReport({ month, organizer }: Props) {
  const { t } = useTranslation()
  const { failed, loading, report, retry } = usePaymentReport(organizer?.id, month)

  return (
    <>
      {!(organizer && month) && <Typography>{t('paymentReport.choose')}</Typography>}
      <PaymentReportStatus failed={failed} loading={loading} onRetry={retry} />
      {organizer && report && (
        <PaymentReportView
          emptyText={t('paymentReport.empty')}
          fileName={paymentReportFileName(organizer.name, report.month)}
          refundsInProgressText={t('paymentReport.notes.refundsInProgress')}
          report={report}
          totalsTitle={t('paymentReport.totals.title')}
        />
      )}
    </>
  )
}
