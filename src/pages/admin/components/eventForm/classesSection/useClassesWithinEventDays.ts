import type { DayKey, EventClass } from '@/types'
import type { SectionProps, TrialClassesEvent } from '../types'
import { enqueueSnackbar } from 'notistack'
import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'

/** The day kept within the event's days: the first or the last one for a day outside them. */
const clampDay = (day: DayKey, first: DayKey, last: DayKey): DayKey => {
  if (day < first) return first
  return day > last ? last : day
}

/** Moves a class dated outside the event's days to the nearest of them, and tells the secretary (KOE-808). */
export const useClassesWithinEventDays = (
  { classes, endDate, startDate }: Pick<TrialClassesEvent, 'classes' | 'endDate' | 'startDate'>,
  onChange: SectionProps['onChange']
) => {
  const { t } = useTranslation()

  useEffect(() => {
    if (!classes.some((c) => c.date < startDate || c.date > endDate)) return

    const newClasses = classes.map((cls): EventClass => {
      const date = clampDay(cls.date, startDate, endDate)
      if (date === cls.date) return cls

      enqueueSnackbar(
        t('event.classMoved', {
          from: `${cls.class}/${t('dateFormat.wdshort', { date: cls.date })}`,
          to: `${cls.class}/${t('dateFormat.wdshort', { date })}`,
        }),
        { variant: 'info' }
      )
      return { ...cls, date }
    })
    onChange?.({ classes: newClasses })
  }, [classes, endDate, onChange, startDate, t])
}
