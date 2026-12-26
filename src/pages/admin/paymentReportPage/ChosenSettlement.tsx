import type { Organizer } from '@/types'
import type { useSettlements } from './useSettlements'
import Alert from '@mui/material/Alert'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import PaymentReportStatus from './PaymentReportStatus'
import SettlementReport from './SettlementReport'
import { isWithoutAccount, settlementFailureText } from './settlementFailure'

interface Props {
  readonly organizer?: Pick<Organizer, 'id' | 'name'>
  readonly settlements: ReturnType<typeof useSettlements>
}

/** The report of the settlement chosen among a club's, or why there is none to choose. */
export default function ChosenSettlement({ organizer, settlements }: Props) {
  const { t } = useTranslation()
  const { chosen, error, failed, loading, retry, update } = settlements

  if (!organizer) return <Typography>{t('paymentReport.settlement.choose')}</Typography>
  if (failed || loading) {
    const text = settlementFailureText(error, t('paymentReport.settlement.failed.list'), t)
    if (isWithoutAccount(error)) return <Alert severity="info">{text}</Alert>
    return <PaymentReportStatus failed={failed} loading={loading} onRetry={retry} text={text} />
  }
  if (!chosen) return <Typography>{t('paymentReport.settlement.empty')}</Typography>

  return (
    <SettlementReport
      key={`${organizer.id}/${chosen.settlementId}`}
      onChange={update}
      organizer={organizer}
      settlement={chosen}
    />
  )
}
