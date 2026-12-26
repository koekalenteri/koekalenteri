import type { PaymentReportRow } from '@/types'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { reportedPayerNotes } from '@/lib/paymentReport'

interface Props {
  readonly rows: readonly PaymentReportRow[]
}

/** Whose names the report's rows have: the one typed on the entry, and Paytrail's when it has given any. */
export default function PayerNotes({ rows }: Props) {
  const { t } = useTranslation()

  return (
    <>
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.payer')}</Typography>
      {reportedPayerNotes(rows, t).map((note) => (
        <Typography key={note} sx={{ color: 'text.secondary' }}>
          {note}
        </Typography>
      ))}
    </>
  )
}
