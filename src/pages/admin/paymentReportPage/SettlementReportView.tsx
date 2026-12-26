import type { Settlement, SettlementReportContent } from '@/types'
import Alert from '@mui/material/Alert'
import AlertTitle from '@mui/material/AlertTitle'
import Typography from '@mui/material/Typography'
import { useAtomValue } from 'jotai'
import { useTranslation } from 'react-i18next'
import { settlementReportFileName } from '@/lib/fileName'
import {
  depositObstacleTexts,
  settlementNotes,
  settlementSpreadsheetRows,
  settlementTotalLines,
} from '@/lib/settlement'
import { languageAtom } from '../../state'
import PaymentReportDownload from './PaymentReportDownload'
import PaymentReportTable from './PaymentReportTable'
import TotalsTable from './TotalsTable'

interface Props {
  readonly organizerName: string
  readonly report: SettlementReportContent
  readonly settlement: Settlement
}

/** A settlement's received report: its sums, what they are made of, the download and the rows. */
export default function SettlementReportView({ organizerName, report, settlement }: Props) {
  const { t } = useTranslation()
  const language = useAtomValue(languageAtom)
  const obstacles = depositObstacleTexts(report, t)
  const lines = settlementTotalLines(report, t)

  return (
    <>
      <TotalsTable
        lines={lines.map((line, index) => ({ ...line, bold: index === lines.length - 1 }))}
        noSumText={t('paymentReport.settlement.noSum')}
        title={t('paymentReport.settlement.totals.title')}
      />
      {obstacles.length > 0 && (
        <Alert severity="warning">
          <AlertTitle>{t('paymentReport.settlement.obstacles.title')}</AlertTitle>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {obstacles.map((obstacle) => (
              <li key={obstacle}>{obstacle}</li>
            ))}
          </ul>
        </Alert>
      )}
      {settlementNotes(report, 'rounding', t).map((note) => (
        <Typography key={note}>{note}</Typography>
      ))}
      <PaymentReportDownload
        fileName={settlementReportFileName(organizerName, settlement)}
        getRows={() => settlementSpreadsheetRows(settlement, report, t, language)}
      />
      {report.rows.length ? (
        <PaymentReportTable rows={report.rows} withFees />
      ) : (
        <Typography>{t('paymentReport.settlement.noRows')}</Typography>
      )}
      <Typography sx={{ color: 'text.secondary' }}>{t('paymentReport.notes.payer')}</Typography>
    </>
  )
}
