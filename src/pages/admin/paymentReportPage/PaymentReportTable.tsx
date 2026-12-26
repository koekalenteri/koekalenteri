import type { PaymentReportRow } from '@/types'
import Paper from '@mui/material/Paper'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Typography from '@mui/material/Typography'
import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import { formatMoneyWithoutCurrency } from '@/lib/money'
import { paymentReportRowTexts } from '@/lib/paymentReport'
import { languageAtom } from '../../state'

interface Props {
  readonly rows: readonly PaymentReportRow[]
}

const formatCents = (cents: number | undefined) =>
  cents === undefined ? undefined : formatMoneyWithoutCurrency(cents / 100)

const NO_WRAP = { whiteSpace: 'nowrap' } as const

/** The report's payments and refunds. The transactions' ids, too long to read here, are in the spreadsheet. */
export default function PaymentReportTable({ rows }: Props) {
  const { t } = useTranslation()
  const language = useAtomValue(languageAtom)
  const title = t('paymentReport.title')

  return (
    // The wide table scrolls within its own box, so it takes focus for the keyboard to scroll it.
    <TableContainer aria-label={title} component={Paper} role="region" tabIndex={0} variant="outlined">
      <Table aria-label={title} size="small">
        <TableHead>
          <TableRow>
            <TableCell>{t('paymentReport.columns.eventDate')}</TableCell>
            <TableCell>{t('paymentReport.columns.eventType')}</TableCell>
            <TableCell>{t('paymentReport.columns.eventName')}</TableCell>
            <TableCell>{t('paymentReport.columns.dog')}</TableCell>
            <TableCell>{t('paymentReport.columns.handler')}</TableCell>
            <TableCell>{t('paymentReport.columns.payer')}</TableCell>
            <TableCell>{t('paymentReport.columns.provider')}</TableCell>
            <TableCell>{t('paymentReport.columns.settledAt')}</TableCell>
            <TableCell>{t('paymentReport.columns.kind')}</TableCell>
            <TableCell align="right">{t('paymentReport.columns.amount')}</TableCell>
            <TableCell align="right">{t('paymentReport.columns.handlingCost')}</TableCell>
            <TableCell>{t('paymentReport.columns.bankReference')}</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => {
            const { dog, eventDate, eventName, handler, kind, payer, provider, settledAt } = paymentReportRowTexts(
              row,
              t,
              language
            )
            return (
              <TableRow key={row.transactionId}>
                <TableCell sx={NO_WRAP}>{eventDate}</TableCell>
                <TableCell sx={NO_WRAP}>{row.event.eventType}</TableCell>
                <TableCell>{eventName}</TableCell>
                <TableCell colSpan={row.registrationMissing ? 2 : undefined}>{dog}</TableCell>
                {!row.registrationMissing && <TableCell>{handler}</TableCell>}
                <TableCell>
                  {payer?.name}
                  {payer && payer.source !== 'recorded' && (
                    <Typography sx={{ color: 'text.secondary', display: 'block' }} variant="caption">
                      {t(`paymentReport.payerSource.${payer.source}`)}
                    </Typography>
                  )}
                </TableCell>
                <TableCell>{provider}</TableCell>
                <TableCell sx={NO_WRAP}>{settledAt}</TableCell>
                <TableCell>{t(`paymentReport.kind.${kind}`)}</TableCell>
                <TableCell align="right" sx={NO_WRAP}>
                  {formatCents(row.amount)}
                </TableCell>
                <TableCell align="right" sx={NO_WRAP}>
                  {formatCents(row.handlingCost)}
                </TableCell>
                <TableCell>{row.bankReference}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </TableContainer>
  )
}
