import type { PaymentReportContent } from '@/lib/paymentReport'
import DownloadOutlined from '@mui/icons-material/DownloadOutlined'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Typography from '@mui/material/Typography'
import { useAtomValue } from 'jotai'
import { enqueueSnackbar } from 'notistack'
import { useTranslation } from 'react-i18next'
import { reportError } from '@/lib/client/error'
import { errorSnackbarOptions } from '@/lib/client/snackbar'
import { downloadXlsx } from '@/lib/client/xlsx'
import { missingEventsNote, paymentReportSpreadsheetRows } from '@/lib/paymentReport'
import { languageAtom } from '../../state'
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

  const download = async () => {
    try {
      await downloadXlsx({
        fileName,
        rows: paymentReportSpreadsheetRows(report, t, language),
        sheetName: t('paymentReport.title'),
      })
    } catch (error) {
      reportError(error)
      enqueueSnackbar(t('paymentReport.downloadFailed'), errorSnackbarOptions)
    }
  }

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
          <Button
            onClick={() => void download()}
            size="small"
            startIcon={<DownloadOutlined />}
            sx={{ alignSelf: 'flex-start' }}
            variant="outlined"
          >
            {t('paymentReport.download')}
          </Button>
          <PaymentReportTable rows={rows} />
        </>
      )}
      <Typography sx={{ color: 'text.secondary' }}>{refundsInProgressText}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.panelRefunds')}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.paytrailFees')}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.payer')}</Typography>
    </>
  )
}
