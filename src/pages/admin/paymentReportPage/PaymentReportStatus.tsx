import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import { useTranslation } from 'react-i18next'
import LoadingIndicator from '../../components/LoadingIndicator'

interface Props {
  readonly failed: boolean
  readonly loading: boolean
  readonly onRetry: () => void
}

/** What stands in for a report that is on its way, or that could not be loaded. */
export default function PaymentReportStatus({ failed, loading, onRetry }: Props) {
  const { t } = useTranslation()

  if (loading) return <LoadingIndicator />
  if (!failed) return null

  return (
    <Alert
      action={
        <Button color="inherit" onClick={onRetry} size="small">
          {t('error.tryAgain')}
        </Button>
      }
      severity="error"
    >
      {t('paymentReport.failed')}
    </Alert>
  )
}
