import Alert from '@mui/material/Alert'
import Button from '@mui/material/Button'
import { useTranslation } from 'react-i18next'
import LoadingIndicator from '../../components/LoadingIndicator'

interface Props {
  readonly failed: boolean
  readonly loading: boolean
  /** Left out when the page has another way to try again. */
  readonly onRetry?: () => void
  /** What failed, when it is not the whole report. */
  readonly text?: string
}

/** What stands in for a report that is on its way, or that could not be loaded. */
export default function PaymentReportStatus({ failed, loading, onRetry, text }: Props) {
  const { t } = useTranslation()

  if (loading) return <LoadingIndicator />
  if (!failed) return null

  return (
    <Alert
      action={
        onRetry && (
          <Button color="inherit" onClick={onRetry} size="small">
            {t('error.tryAgain')}
          </Button>
        )
      }
      severity="error"
    >
      {text ?? t('paymentReport.failed')}
    </Alert>
  )
}
