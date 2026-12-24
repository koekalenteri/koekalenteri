import type { ChangeEvent } from 'react'
import type { RetrieveType } from '@/types'
import type { BasicInfoEvent, SectionProps } from '../types'
import FormControl from '@mui/material/FormControl'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormHelperText from '@mui/material/FormHelperText'
import FormLabel from '@mui/material/FormLabel'
import Grid from '@mui/material/Grid'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { hasRetrieveTypeChoice, requiresRetrieveType } from '@/lib/event'

interface Props extends Pick<SectionProps, 'disabled' | 'onChange'> {
  readonly error?: boolean
  readonly eventType: BasicInfoEvent['eventType']
  readonly helperText?: string
  /** Whether the event type table marks the type official. */
  readonly official?: boolean
  readonly required?: boolean
  readonly retrieveType: BasicInfoEvent['retrieveType']
}

const RETRIEVE_TYPES: RetrieveType[] = ['game', 'dummies']

const RETRIEVE_TYPE_SET = new Set<string>(RETRIEVE_TYPES)

const isRetrieveType = (value: string): value is RetrieveType => RETRIEVE_TYPE_SET.has(value)

/** Game or dummies: a B-trial must say it (KOE-439), an unofficial event may (KOE-1505), the others do not. */
export default function RetrieveTypeChoice({
  disabled,
  error,
  eventType,
  helperText,
  official,
  onChange,
  required,
  retrieveType,
}: Props) {
  const { t } = useTranslation()
  const handleChange = useCallback(
    (_e: ChangeEvent<HTMLInputElement>, value: string) => {
      // Not saying it is sent as null, which removes the stored value.
      onChange?.({ retrieveType: isRetrieveType(value) ? value : null })
    },
    [onChange]
  )

  if (!hasRetrieveTypeChoice(eventType, official)) return null

  return (
    <Grid container spacing={1}>
      <Grid sx={{ width: 600 }}>
        <FormControl disabled={disabled} error={error} required={required}>
          <FormLabel id="retrieveType-label">{t('event.retrieveType')}</FormLabel>
          <RadioGroup
            aria-describedby={helperText ? 'retrieveType-helper' : undefined}
            aria-labelledby="retrieveType-label"
            name="retrieveType"
            onChange={handleChange}
            row
            value={retrieveType ?? ''}
          >
            {RETRIEVE_TYPES.map((type) => (
              <FormControlLabel control={<Radio />} key={type} label={t(`event.retrieveTypes.${type}`)} value={type} />
            ))}
            {requiresRetrieveType(eventType) ? null : (
              <FormControlLabel control={<Radio />} label={t('event.retrieveTypes.unspecified')} value="" />
            )}
          </RadioGroup>
          {helperText ? <FormHelperText id="retrieveType-helper">{helperText}</FormHelperText> : null}
        </FormControl>
      </Grid>
    </Grid>
  )
}
