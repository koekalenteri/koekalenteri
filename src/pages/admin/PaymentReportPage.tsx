import type { DayKey } from '../../types'
import Stack from '@mui/material/Stack'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import Typography from '@mui/material/Typography'
import { DatePicker } from '@mui/x-date-pickers'
import { useAtomValue } from 'jotai'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { addMonths, dayOf, monthDays, monthKeyOf, TIME_ZONE } from '../../lib/day'
import { settlementName } from '../../lib/settlement'
import AutocompleteSingle from '../components/AutocompleteSingle'
import { pickerDate, useDayField } from '../components/dayPicker'
import ChosenSettlement from './paymentReportPage/ChosenSettlement'
import MonthReport from './paymentReportPage/MonthReport'
import { useSettlements } from './paymentReportPage/useSettlements'
import { adminUserOrganizersAtom } from './state'

const finnishToday = () => dayOf(new Date(), TIME_ZONE)

/** The month to ask for, or undefined while the picker holds none, or one still to come. */
const reportMonth = (day: DayKey | undefined): string | undefined => {
  const month = day && monthKeyOf(day)
  return month && month <= monthKeyOf(finnishToday()) ? month : undefined
}

/** What the report covers: a calendar month, or one deposit of Paytrail's to the club. */
type Scope = 'month' | 'settlement'

export default function PaymentReportPage() {
  const { t } = useTranslation()
  const organizers = useAtomValue(adminUserOrganizersAtom)
  const [scope, setScope] = useState<Scope>('month')
  const [organizerId, setOrganizerId] = useState<string>()
  // Last month is the one just closed, which is the one to check against Paytrail's statement.
  const [day, setDay] = useState<DayKey | undefined>(() => addMonths(finnishToday(), -1))
  const monthField = useDayField(day, setDay)

  const organizer = organizers.length === 1 ? organizers[0] : organizers.find(({ id }) => id === organizerId)
  const month = reportMonth(day)
  const isByMonth = scope === 'month'
  const settlements = useSettlements(isByMonth ? undefined : organizer?.id)

  return (
    <Stack spacing={2} sx={{ p: 1, width: '100%' }}>
      <Typography variant="h1">{t('paymentReport.title')}</Typography>

      <ToggleButtonGroup
        aria-label={t('paymentReport.scope.title')}
        color="primary"
        exclusive
        onChange={(_event, next: Scope | null) => next && setScope(next)}
        size="small"
        value={scope}
      >
        <ToggleButton value="month">{t('paymentReport.scope.month')}</ToggleButton>
        <ToggleButton value="settlement">{t('paymentReport.scope.settlement')}</ToggleButton>
      </ToggleButtonGroup>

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
        {isByMonth && (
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
        )}
        {!isByMonth && settlements.chosen && (
          <AutocompleteSingle
            disableClearable
            getOptionKey={({ settlementId }) => settlementId}
            getOptionLabel={(settlement) => settlementName(settlement, t)}
            isOptionEqualToValue={(option, value) => option.settlementId === value.settlementId}
            label={t('paymentReport.settlement.choice')}
            onChange={({ settlementId }) => settlements.choose(settlementId)}
            options={settlements.settlements ?? []}
            size="small"
            sx={{ maxWidth: 400 }}
            value={settlements.chosen}
          />
        )}
      </Stack>

      {isByMonth ? (
        <MonthReport month={month} organizer={organizer} />
      ) : (
        <ChosenSettlement organizer={organizer} settlements={settlements} />
      )}
    </Stack>
  )
}
