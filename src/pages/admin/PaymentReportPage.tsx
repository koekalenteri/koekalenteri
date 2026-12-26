import type { DayKey } from '../../types'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { DatePicker } from '@mui/x-date-pickers'
import { useAtomValue } from 'jotai'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addMonths, dayOf, monthDays, monthKeyOf, TIME_ZONE } from '../../lib/day'
import { paymentReportFileName } from '../../lib/fileName'
import AutocompleteSingle from '../components/AutocompleteSingle'
import { pickerDate, useDayField } from '../components/dayPicker'
import PaymentReportStatus from './paymentReportPage/PaymentReportStatus'
import PaymentReportView from './paymentReportPage/PaymentReportView'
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
    </Stack>
  )
}
