import type { Organizer, Settlement } from '@/types'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { settlementFetchedText } from '@/lib/settlement'
import PaymentReportStatus from './PaymentReportStatus'
import SettlementReportView from './SettlementReportView'
import { settlementFailureText } from './settlementFailure'
import { useSettlementReport } from './useSettlementReport'

interface Props {
  readonly onChange: (settlement: Settlement) => void
  readonly organizer: Pick<Organizer, 'id' | 'name'>
  readonly settlement: Settlement
}

/** One settlement: where its report stands, what can be done about it, and the report once it has come. */
export default function SettlementReport({ onChange, organizer, settlement }: Props) {
  const { t } = useTranslation()
  const { failure, look, notReceived, progress, report, request } = useSettlementReport(
    organizer.id,
    settlement,
    onChange
  )
  const { receivedAt } = settlement
  const isWaiting = progress === 'waiting'

  const standingText = () => {
    if (isWaiting) return t(`paymentReport.settlement.${receivedAt ? 'waitingAgain' : 'waiting'}`)
    if (progress === 'paused') return t(`paymentReport.settlement.${receivedAt ? 'notYetAgain' : 'notYet'}`)
    if (notReceived) return t(`paymentReport.settlement.${receivedAt ? 'notReceivedAgain' : 'notReceived'}`)
    return settlement.status === 'new' ? t('paymentReport.settlement.notFetched') : undefined
  }

  const standing = standingText()

  if (progress === 'loading' && !report) return <PaymentReportStatus failed={false} loading />

  return (
    <>
      <PaymentReportStatus
        failed={failure !== undefined}
        loading={false}
        onRetry={failure?.call === 'look' ? look : undefined}
        text={settlementFailureText(failure?.error, t('paymentReport.settlement.failed.report'), t)}
      />
      <Stack role="status" spacing={1}>
        {standing && (
          <Stack direction="row" sx={{ alignItems: 'center', gap: 1 }}>
            {isWaiting && <CircularProgress aria-hidden size={20} />}
            <Typography>{standing}</Typography>
          </Stack>
        )}
        {receivedAt && <Typography>{settlementFetchedText(receivedAt, t)}</Typography>}
      </Stack>
      {progress === 'paused' && (
        <Button onClick={look} size="small" sx={{ alignSelf: 'flex-start' }} variant="outlined">
          {t('paymentReport.settlement.lookAgain')}
        </Button>
      )}
      {progress === 'idle' && failure?.call !== 'look' && (
        <Button
          onClick={() => void request()}
          size="small"
          sx={{ alignSelf: 'flex-start' }}
          variant={receivedAt ? 'outlined' : 'contained'}
        >
          {t(`paymentReport.settlement.${receivedAt ? 'fetchAgain' : 'fetch'}`)}
        </Button>
      )}
      {report && <SettlementReportView organizerName={organizer.name} report={report} settlement={settlement} />}
    </>
  )
}
