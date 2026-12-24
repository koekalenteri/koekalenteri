import type { PaymentReturn } from './paymentReturn'
import Paper from '@mui/material/Paper'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import LinkButton from '../components/LinkButton'

interface Props {
  readonly paymentReturn: PaymentReturn
}

/**
 * What a payer sees who comes back from the payment provider where the entry cannot be opened: too
 * late for the return to open it, in a tab that did not start the payment (KOE-1625). Whether a
 * confirmation email has gone out is not known here: an entry paid at entry gets its first one from a
 * successful payment, and a payment charged twice sends none. So the text says "if". Only after a
 * failed payment does it tell to enter again, as otherwise the fee may already have been charged.
 */
export const PaymentReturnNotice = ({ paymentReturn }: Props) => {
  const { t } = useTranslation()

  return (
    <Paper sx={{ p: 1, width: '100%' }} elevation={0}>
      <LinkButton sx={{ mb: 1, pl: 0 }} to="/" text={t('goHome')} />
      <Typography variant="h2" component="p" sx={{ mb: 1 }}>
        {t(`registration.paymentReturn.${paymentReturn}`)}
      </Typography>
      <Typography sx={{ mb: 1 }}>{t('registration.paymentReturn.openFromEmail')}</Typography>
      <Typography>
        {t(
          paymentReturn === 'failed' ? 'registration.paymentReturn.noEmailFailed' : 'registration.paymentReturn.noEmail'
        )}
      </Typography>
    </Paper>
  )
}
