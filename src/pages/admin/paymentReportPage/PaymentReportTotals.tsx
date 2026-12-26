import type { PaymentReportRow } from '@/types'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableRow from '@mui/material/TableRow'
import { useTranslation } from 'react-i18next'
import { formatMoney } from '@/lib/money'
import { paymentReportTotals } from '@/lib/paymentReport'

interface Props {
  readonly rows: readonly PaymentReportRow[]
  readonly title: string
}

/** The report's sums. The handling fees kept come after the net, which does not hold them. */
export default function PaymentReportTotals({ rows, title }: Props) {
  const { t } = useTranslation()
  const { handlingCost, net, payments, refunds } = paymentReportTotals(rows)
  const lines = [
    { cents: payments.amount, count: payments.count, name: t('paymentReport.totals.payments') },
    // Taken from zero, so that a report without refunds does not read -0,00 €.
    { cents: 0 - refunds.amount, count: refunds.count, name: t('paymentReport.totals.refunds') },
    { bold: true, cents: net, name: t('paymentReport.totals.net') },
    { cents: handlingCost, name: t('paymentReport.totals.handlingCost') },
  ]

  return (
    <Table aria-label={title} size="small" sx={{ alignSelf: 'flex-start', width: 'auto' }}>
      <TableBody>
        {lines.map(({ bold, cents, count, name }) => (
          <TableRow key={name} sx={bold ? { '& .MuiTableCell-root': { fontWeight: 'bold' } } : undefined}>
            <TableCell component="th" scope="row">
              {count === undefined ? name : `${name} (${count})`}
            </TableCell>
            <TableCell align="right">{formatMoney(cents / 100)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
