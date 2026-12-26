import type { Theme } from '@mui/material'
import type { FocusEvent } from 'react'
import type { DayKey } from '../../types'
import type { PickerValue } from './dayPicker'
import Box from '@mui/material/Box'
import FormControl from '@mui/material/FormControl'
import { DatePicker } from '@mui/x-date-pickers'
import { isValid } from 'date-fns/isValid'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import useDebouncedCallback from '../../hooks/useDebouncedCallback'
import { pickedDayOf } from '../../lib/day'
import { isYearBeingTyped, pickerDate, useTypedIntoEmpty } from './dayPicker'

/** A day of the range, or none: what the callers give and get. */
export type DayValue = DayKey | null

export interface Props {
  readonly defaultStart?: DayKey
  readonly defaultEnd?: DayKey
  readonly start: DayValue
  readonly startDisabled?: boolean
  readonly startLabel: string
  readonly startError?: boolean
  readonly startHelperText?: string
  readonly end: DayValue
  readonly endDisabled?: boolean
  readonly endLabel: string
  readonly endError?: boolean
  readonly endHelperText?: string
  readonly range?: { start?: DayKey; end?: DayKey }
  readonly required?: boolean
  readonly onChange?: (start: DayValue, end: DayValue) => void
}

/** The first and last day a field takes, both included. */
interface Bounds {
  min?: DayKey
  max?: DayKey
}

/** The later of two days, either of which may be missing. */
const laterDay = (a: DayKey | undefined, b: DayKey | undefined) => (a && b && b > a ? b : (a ?? b))

const isOutside = (day: DayKey, { min, max }: Bounds) => (!!min && day < min) || (!!max && day > max)

/**
 * The day a picked value stands for: none for a cleared field, the old value for one that is not a
 * whole day or falls outside the bounds. Days compare as text: the picker offers every day from
 * minDate to maxDate, and what is accepted here is what the callers save.
 */
const coerceToDayValue = (picked: PickerValue, bounds: Bounds, fallback: DayValue): DayValue => {
  if (!picked) return null
  const day = pickedDayOf(picked)
  if (!day || isOutside(day, bounds)) return fallback
  return day
}

/**
 * One end of the range as its field holds it. A picked day is passed on 100 ms after the last change, or
 * as focus leaves the field: a day typed just before Tallenna is clicked is there for that click. The
 * field shows what it holds until then, whole day or not: the picker takes back what its value does not
 * follow, and the month typed next would then land on the old day. What is no whole day yet, such as the
 * 31st of a month without one or a year being typed, is not passed on, nor does it replace the day that
 * waits. A whole day the bounds reject is passed on as the old value, but may be on its way to one they
 * take: the 5th before the month is changed. Left like that, the field goes back to the value, and an
 * empty one empties again (KOE-1779).
 */
const useRangeDay = (value: DayValue, bounds: Bounds, pass: (day: DayValue) => void) => {
  const typed = useTypedIntoEmpty(value)
  const [held, setHeld] = useState<{ readonly picked: PickerValue }>()
  const passSoon = useDebouncedCallback(
    (picked: PickerValue) => {
      const day = coerceToDayValue(picked, bounds, value)
      if (picked && day !== pickedDayOf(picked)) typed.untrack()
      else setHeld((current) => (current?.picked === picked ? undefined : current))
      pass(day)
    },
    100,
    { flushOnBlur: 'group' }
  )
  const onChange = (picked: PickerValue) => {
    typed.track(picked)
    setHeld({ picked })
    if (picked && (!isValid(picked) || isYearBeingTyped(picked))) return
    passSoon(picked)
  }
  const onBlur = (event: FocusEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setHeld(undefined)
  }
  return { onBlur, onChange, shown: held ? held.picked : typed.shown }
}

function dayStyle(date: Date, selected: boolean, defaultDay?: DayKey) {
  const isDefault = !!defaultDay && pickedDayOf(date) === defaultDay
  const hilight = isDefault && !selected
  return {
    border: hilight ? (theme: Theme) => `2px solid ${theme.palette.secondary.light}` : undefined,
  }
}

export default function DateRange({
  defaultEnd,
  defaultStart,
  end,
  endDisabled,
  endError,
  endHelperText,
  endLabel,
  range,
  required,
  start,
  startDisabled,
  startError,
  startHelperText,
  startLabel,
  onChange,
}: Props) {
  const { t } = useTranslation()
  const startBounds: Bounds = { max: range?.end, min: range?.start }
  // The end is never before the start.
  const endBounds: Bounds = { max: range?.end, min: laterDay(range?.start, start ?? undefined) }

  const startField = useRangeDay(start, startBounds, (day) => onChange?.(day, end))
  const endField = useRangeDay(end, endBounds, (day) => onChange?.(start, day))

  return (
    // Side by side where both fit with their labels readable, one under the other on a phone.
    <Box sx={{ columnGap: 1, display: 'flex', flexWrap: 'wrap', rowGap: 1, width: '100%' }}>
      <FormControl onBlur={startField.onBlur} sx={{ flex: '1 1 200px' }}>
        <DatePicker
          referenceDate={pickerDate(defaultStart)}
          disabled={startDisabled}
          label={startLabel}
          value={startField.shown}
          format={t('dateFormatString.long')}
          minDate={pickerDate(startBounds.min)}
          maxDate={pickerDate(range?.end)}
          onChange={startField.onChange}
          slotProps={{
            actionBar: {
              actions: ['clear', 'cancel', 'accept'],
            },
            day: ({ day, isDaySelected }) => ({ sx: dayStyle(day, isDaySelected, defaultStart) }),
            textField: { error: startError, helperText: startHelperText, required },
            toolbar: {
              hidden: true,
            },
          }}
        />
      </FormControl>

      <FormControl onBlur={endField.onBlur} sx={{ flex: '1 1 200px' }}>
        <DatePicker
          referenceDate={pickerDate(defaultEnd)}
          disabled={endDisabled}
          label={endLabel}
          value={endField.shown}
          format={t('dateFormatString.long')}
          minDate={pickerDate(endBounds.min)}
          maxDate={pickerDate(range?.end)}
          onChange={endField.onChange}
          slotProps={{
            actionBar: {
              actions: ['clear', 'cancel', 'accept'],
            },
            day: ({ day, isDaySelected }) => ({ sx: dayStyle(day, isDaySelected, defaultEnd) }),
            textField: { error: endError, helperText: endHelperText, required },
            toolbar: {
              hidden: true,
            },
          }}
        />
      </FormControl>
    </Box>
  )
}
