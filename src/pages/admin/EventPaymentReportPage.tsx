import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { eventPaymentReportFileName } from '../../lib/fileName'
import { isConfirmedEvent } from '../../lib/typeGuards'
import { Path } from '../../routeConfig'
import { EntryPageHeader } from './components/EntryPageHeader'
import EventNotFound from './components/EventNotFound'
import PaymentReportStatus from './paymentReportPage/PaymentReportStatus'
import PaymentReportView from './paymentReportPage/PaymentReportView'
import { useEventPaymentReport } from './paymentReportPage/useEventPaymentReport'
import { adminEventAtom } from './state'
import { useAdminEventScope } from './state/eventScope'

/** The payments and refunds of one event over its whole life, whatever the month (KOE-1527). */
export default function EventPaymentReportPage() {
  const { t } = useTranslation()
  const { id: eventId = '' } = useParams()
  useAdminEventScope(eventId)
  const event = useAtomValue(adminEventAtom(eventId))
  const { failed, loading, report, retry } = useEventPaymentReport(event?.id)

  if (!event?.id) {
    return <EventNotFound />
  }

  return (
    <Paper
      elevation={2}
      sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, maxHeight: '100%', maxWidth: '100%' }}
    >
      <EntryPageHeader
        // A cancelled trial has payments and refunds too, but no event view to go back to.
        back={isConfirmedEvent(event) ? undefined : { label: t('backToEventsList'), to: Path.admin.events }}
        event={event}
        title={t('paymentReport.title')}
      />
      <Stack spacing={2} sx={{ flexGrow: 1, overflow: 'auto', p: 2 }}>
        <PaymentReportStatus failed={failed} loading={loading} onRetry={retry} />
        {report && (
          <PaymentReportView
            emptyText={t('paymentReport.event.empty')}
            fileName={eventPaymentReportFileName(event)}
            refundsInProgressText={t('paymentReport.event.refundsInProgress')}
            report={report}
            totalsTitle={t('paymentReport.event.totals')}
          />
        )}
      </Stack>
    </Paper>
  )
}
