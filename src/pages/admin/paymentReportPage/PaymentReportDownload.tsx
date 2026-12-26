import type { SpreadsheetValue } from '@/lib/paymentReport'
import DownloadOutlined from '@mui/icons-material/DownloadOutlined'
import Button from '@mui/material/Button'
import { enqueueSnackbar } from 'notistack'
import { useTranslation } from 'react-i18next'
import { reportError } from '@/lib/client/error'
import { errorSnackbarOptions } from '@/lib/client/snackbar'
import { downloadXlsx } from '@/lib/client/xlsx'

interface Props {
  readonly fileName: string
  /** Makes the sheet, only when it is asked for. */
  readonly getRows: () => SpreadsheetValue[][]
}

/** Downloads a report as a spreadsheet, and says so when that fails. */
export default function PaymentReportDownload({ fileName, getRows }: Props) {
  const { t } = useTranslation()

  const download = async () => {
    try {
      await downloadXlsx({ fileName, rows: getRows(), sheetName: t('paymentReport.title') })
    } catch (error) {
      reportError(error)
      enqueueSnackbar(t('paymentReport.downloadFailed'), errorSnackbarOptions)
    }
  }

  return (
    <Button
      onClick={() => void download()}
      size="small"
      startIcon={<DownloadOutlined />}
      sx={{ alignSelf: 'flex-start' }}
      variant="outlined"
    >
      {t('paymentReport.download')}
    </Button>
  )
}
