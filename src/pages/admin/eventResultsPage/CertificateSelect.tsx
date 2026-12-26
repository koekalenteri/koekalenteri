import type { CertificateWarning } from '@/lib/certificates'
import type { Certificate } from '@/types'
import Box from '@mui/material/Box'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import { useTranslation } from 'react-i18next'
import { CERTIFICATES } from '@/lib/certificates'
import { formatCertificate } from '@/lib/results'
import { cellLayout } from '../../components/stationScoring/RoundOutcome'

interface Props {
  readonly value?: Certificate
  readonly stored?: Certificate
  /** The dog's class awards certificates. Where it does not, only the one the dog has is on offer, to be cleared. */
  readonly awarded: boolean
  readonly disabled?: boolean
  /** A table cell: a narrow dash under the column header until a certificate is chosen. */
  readonly inline?: boolean
  readonly warnings?: readonly CertificateWarning[]
  readonly onChange: (certificate?: Certificate) => void
}

/** The certificate the judges awarded the dog: none, SERT or vara-SERT, with what to check of it under it. */
export const CertificateSelect = ({
  value,
  stored,
  awarded,
  disabled,
  inline = false,
  warnings = [],
  onChange,
}: Props) => {
  const { t } = useTranslation()
  const { cellSx, fieldSx, label, slotProps } = cellLayout(inline, value ?? '', t('results.certificate'))
  const offered = CERTIFICATES.filter((item) => awarded || item === stored || item === value)

  return (
    <Stack sx={cellSx}>
      <TextField
        disabled={disabled}
        // Its own lines, so that the reasons are read apart; tied to the field for a screen reader.
        helperText={
          warnings.length > 0 &&
          warnings.map((warning) => (
            <Box component="span" key={warning} sx={{ display: 'block' }}>
              {t(`results.certificateWarning.${warning}`)}
            </Box>
          ))
        }
        label={label}
        onChange={({ target }) => onChange(CERTIFICATES.find((item) => item === target.value))}
        select
        size="small"
        slotProps={{ ...slotProps, formHelperText: { sx: { color: 'warning.dark', mx: 0 } } }}
        sx={fieldSx}
        value={value ?? ''}
      >
        <MenuItem value="">{t('results.certificateNone')}</MenuItem>
        {offered.map((item) => (
          <MenuItem key={item} value={item}>
            {formatCertificate(item, t)}
          </MenuItem>
        ))}
      </TextField>
    </Stack>
  )
}
