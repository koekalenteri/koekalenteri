import type { ReactNode } from 'react'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'

interface BasePlacesTableProps {
  headers: string[]
  children: ReactNode
}

export default function BasePlacesTable({ headers, children }: Readonly<BasePlacesTableProps>) {
  return (
    <Table
      size="small"
      sx={{
        // Three classes with their totals fit a phone's width: a count has three digits at most.
        '& .MuiTableCell-root': { px: { sm: 2, xs: 0.5 } },
        '& .MuiTextField-root': { m: 0, width: { sm: '10ch', xs: '6ch' } },
      }}
    >
      <TableHead>
        <TableRow>
          {headers.map((header, index) => (
            <TableCell key={header} align={index > 0 ? 'center' : 'left'}>
              {header}
            </TableCell>
          ))}
        </TableRow>
      </TableHead>
      <TableBody>{children}</TableBody>
    </Table>
  )
}
