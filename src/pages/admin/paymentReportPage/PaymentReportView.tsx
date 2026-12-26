import type { PaymentReportContent } from '@/lib/paymentReport'
import Alert from '@mui/material/Alert'
import Typography from '@mui/material/Typography'
import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import { missingEventsNote, paymentReportSpreadsheetRows, settlementColumnNotes } from '@/lib/paymentReport'
import { languageAtom } from '../../state'
import PayerNotes from './PayerNotes'
import PaymentReportDownload from './PaymentReportDownload'
import PaymentReportTable from './PaymentReportTable'
import PaymentReportTotals from './PaymentReportTotals'

interface Props {
  /** Shown in place of the totals and the table when the report has no rows. */
  readonly emptyText: string
  readonly fileName: string
  /** Which report a refund in progress comes to. */
  readonly refundsInProgressText: string
  readonly report: PaymentReportContent
  readonly totalsTitle: string
}

/** A month's or an event's report: its totals, the download, the rows and what is not in them. */
export default function PaymentReportView({ emptyText, fileName, refundsInProgressText, report, totalsTitle }: Props) {
  const { t } = useTranslation()
  const language = useAtomValue(languageAtom)
  const { rows } = report
  const missingNote = missingEventsNote(report.eventMissing, t)

  return (
    <>
      {rows.length === 0 ? (
        <Typography>{emptyText}</Typography>
      ) : (
        <PaymentReportTotals rows={rows} title={totalsTitle} />
      )}
      {missingNote && <Alert severity="info">{missingNote}</Alert>}
      {rows.length > 0 && (
        <>
          <PaymentReportDownload
            fileName={fileName}
            getRows={() => paymentReportSpreadsheetRows(report, t, language)}
          />
          <PaymentReportTable rows={rows} />
        </>
      )}
      {settlementColumnNotes(rows, t).map((note) => (
        <Typography key={note} sx={{ color: 'text.secondary' }}>
          {note}
        </Typography>
      ))}
      <Typography sx={{ color: 'text.secondary' }}>{refundsInProgressText}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.panelRefunds')}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.paytrailFees')}</Typography>
      <PayerNotes rows={rows} />
    </>
  )
}
