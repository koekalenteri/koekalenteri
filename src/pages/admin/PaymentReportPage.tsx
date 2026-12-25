import type { DayKey, PaymentReport } from '../../types'
import DownloadOutlined from '@mui/icons-material/DownloadOutlined'
import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { DatePicker } from '@mui/x-date-pickers'
import { useAtomValue } from 'jotai'
import { enqueueSnackbar } from 'notistack'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { reportError } from '../../lib/client/error'
import { errorSnackbarOptions } from '../../lib/client/snackbar'
import { downloadXlsx } from '../../lib/client/xlsx'
import { addMonths, dayOf, monthDays, monthKeyOf, TIME_ZONE } from '../../lib/day'
import { paymentReportFileName } from '../../lib/fileName'
import { missingEventsNote, paymentReportSpreadsheetRows } from '../../lib/paymentReport'
import AutocompleteSingle from '../components/AutocompleteSingle'
import { pickerDate, useDayField } from '../components/dayPicker'
import LoadingIndicator from '../components/LoadingIndicator'
import { languageAtom } from '../state'
import PaymentReportTable from './paymentReportPage/PaymentReportTable'
import PaymentReportTotals from './paymentReportPage/PaymentReportTotals'
import { usePaymentReport } from './paymentReportPage/usePaymentReport'
import { adminUserOrganizersAtom } from './state'

const finnishToday = () => dayOf(new Date(), TIME_ZONE)

/** The month to ask for, or undefined while the picker holds none, or one still to come. */
const reportMonth = (day: DayKey | undefined): string | undefined => {
  const month = day && monthKeyOf(day)
  return month && month <= monthKeyOf(finnishToday()) ? month : undefined
}

export default function PaymentReportPage() {
  const { t } = useTranslation()
  const organizers = useAtomValue(adminUserOrganizersAtom)
  const [organizerId, setOrganizerId] = useState<string>()
  // Last month is the one just closed, which is the one to check against Paytrail's statement.
  const [day, setDay] = useState<DayKey | undefined>(() => addMonths(finnishToday(), -1))
  const monthField = useDayField(day, setDay)

  const organizer = organizers.length === 1 ? organizers[0] : organizers.find(({ id }) => id === organizerId)
  const month = reportMonth(day)
  const { failed, loading, report, retry } = usePaymentReport(organizer?.id, month)

  return (
    <Stack spacing={2} sx={{ p: 1, width: '100%' }}>
      <Typography variant="h1">{t('paymentReport.title')}</Typography>

      <Stack direction="row" sx={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 2 }}>
        <AutocompleteSingle
          disabled={organizers.length < 2}
          getOptionLabel={({ name }) => name}
          label={t('organization')}
          onChange={(chosen) => setOrganizerId(chosen?.id)}
          options={organizers}
          size="small"
          sx={{ maxWidth: 300 }}
          value={organizer ?? null}
        />
        <DatePicker
          format="MM/yyyy"
          label={t('paymentReport.month')}
          maxDate={pickerDate(monthDays(monthKeyOf(finnishToday()))?.last)}
          onChange={monthField.onChange}
          openTo="month"
          slotProps={{ textField: { size: 'small' } }}
          value={monthField.value}
          views={['year', 'month']}
        />
      </Stack>

      {!(organizer && month) && <Typography>{t('paymentReport.choose')}</Typography>}
      {loading && <LoadingIndicator />}
      {failed && (
        <Alert
          action={
            <Button color="inherit" onClick={retry} size="small">
              {t('error.tryAgain')}
            </Button>
          }
          severity="error"
        >
          {t('paymentReport.failed')}
        </Alert>
      )}
      {organizer && report && <ReportView organizerName={organizer.name} report={report} />}
    </Stack>
  )
}

interface ReportViewProps {
  readonly organizerName: string
  readonly report: PaymentReport
}

function ReportView({ organizerName, report }: ReportViewProps) {
  const { t } = useTranslation()
  const language = useAtomValue(languageAtom)
  const { month, rows } = report
  const missingNote = missingEventsNote(report.eventMissing, t)

  const download = async () => {
    try {
      await downloadXlsx({
        fileName: paymentReportFileName(organizerName, month),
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
      {rows.length === 0 ? <Typography>{t('paymentReport.empty')}</Typography> : <PaymentReportTotals rows={rows} />}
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
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.refundsInProgress')}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.panelRefunds')}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.paytrailFees')}</Typography>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.payer')}</Typography>
    </>
  )
}
