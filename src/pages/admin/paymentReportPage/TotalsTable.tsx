import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableRow from '@mui/material/TableRow'
import { formatMoney } from '@/lib/money'

interface TotalsLine {
  readonly bold?: boolean
  readonly cents: number | undefined
  readonly count?: number
  readonly name: string
}

interface Props {
  readonly lines: readonly TotalsLine[]
  /** What a line without a sum says in its place. */
  readonly noSumText?: string
  readonly title: string
}

/** A report's sums, one on a line. */
export default function TotalsTable({ lines, noSumText, title }: Props) {
  return (
    <Table aria-label={title} size="small" sx={{ alignSelf: 'flex-start', width: 'auto' }}>
      <TableBody>
        {lines.map(({ bold, cents, count, name }) => (
          <TableRow key={name} sx={bold ? { '& .MuiTableCell-root': { fontWeight: 'bold' } } : undefined}>
            <TableCell component="th" scope="row">
              {count === undefined ? name : `${name} (${count})`}
            </TableCell>
            <TableCell align="right">{cents === undefined ? noSumText : formatMoney(cents / 100)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
