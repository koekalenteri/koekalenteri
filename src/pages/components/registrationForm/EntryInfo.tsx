import type { SyntheticEvent } from 'react'
import type {
  ClassKey,
  DayKey,
  PublicConfirmedEvent,
  Registration,
  RegistrationDate,
  RegistrationTime,
  ReserveChoise,
} from '@/types'
import Grid from '@mui/material/Grid'
import { useAtomValue } from 'jotai'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAdminEventRegistrationDates } from '@/hooks/useAdminEventRegistrationDates'
import { useLocalState } from '@/hooks/useLocalState'
import { formatDate } from '@/i18n/dates'
import { classLabel, eventDates, registrationDates, uniqueClasses } from '@/lib/event'
import { isEventClass } from '@/lib/eventClass'
import { getRegistrationClass } from '@/lib/registration'
import { unique } from '@/lib/utils'
import { languageAtom } from '@/pages/state/user/atoms'
import AutocompleteMulti from '../AutocompleteMulti'
import AutocompleteSingle from '../AutocompleteSingle'
import CollapsibleSection from '../CollapsibleSection'

// Helper to sort registration dates
const sortRegistrationDates = (dates: RegistrationDate[]): RegistrationDate[] => {
  return [...dates].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date)
    if (a.time && b.time) return a.time.localeCompare(b.time)
    return 0
  })
}

/** The notices offered for a reserve place, from the shortest to the longest. */
const RESERVE_CHOISES: ReserveChoise[] = ['ANY', 'DAY', 'THREE_DAYS', 'WEEK']

interface Props {
  readonly classDate?: string
  readonly classDisabled?: boolean
  readonly className?: string
  readonly disabled?: boolean
  readonly errorStates: { [Property in keyof Registration]?: boolean }
  readonly event: PublicConfirmedEvent
  readonly helperTexts: { [Property in keyof Registration]?: string }
  readonly onChange?: (props: Partial<Registration>) => void
  readonly onOpenChange?: (value: boolean) => void
  readonly open?: boolean
  readonly reg: Partial<Registration>
}

export function EntryInfo({
  classDate,
  classDisabled,
  className,
  disabled,
  errorStates,
  event,
  helperTexts,
  onChange,
  onOpenChange,
  open,
  reg,
}: Props) {
  const { t } = useTranslation()
  const language = useAtomValue(languageAtom)

  // Extract label formatters
  // The registrant picks a class by its name (an own class's, KOE-674); the registration keeps the code.
  const getClassLabel = useCallback((key: ClassKey) => classLabel(event, key, language), [event, language])
  const getRegDateLabel = useCallback((o: DayKey) => t('dateFormat.wdshort', { date: o }), [t])
  const getTimeSuffix = useCallback(
    (time?: RegistrationTime) => {
      if (!time) return ''
      const label = t(`registration.timeLong.${time}`)
      return ` ${label}`
    },
    [t]
  )
  const getRegDateTimeLabel = useCallback(
    (o: RegistrationDate) => t('dateFormat.weekday', { date: o.date }) + getTimeSuffix(o.time),
    [getTimeSuffix, t]
  )
  // The summary spells the day out, since the pickers that would give it context may be hidden.
  const getRegDateSummaryLabel = useCallback(
    (o: RegistrationDate) => t('dateFormat.wdshort', { date: o.date }) + getTimeSuffix(o.time),
    [getTimeSuffix, t]
  )
  const getReserveChoiceLabel = useCallback(
    (o: ReserveChoise | ''): string => (o === '' ? '' : t(`registration.reserveChoises.${o}`)),
    [t]
  )

  // Extract date and class calculations
  const classes = useMemo(() => uniqueClasses(event), [event])
  const regDates = useAdminEventRegistrationDates(event, reg.class ?? className)
  const dates = unique(regDates.map((rd) => rd.date))

  // Helper function to determine initial filter dates
  const getInitialFilterDates = useCallback(() => {
    const selectedDates = reg.eventId === event.id ? (reg.dates?.filter((rd) => dates.includes(rd.date)) ?? []) : []
    const tmpDates = selectedDates.length ? selectedDates.map((rd) => rd.date) : dates

    return unique(
      classDate ? regDates.filter((d) => formatDate(d.date, 'dd.MM.') === classDate).map((rd) => rd.date) : tmpDates
    )
  }, [classDate, dates, event.id, reg.dates, reg.eventId, regDates])

  // Local state for form fields with debounced updates
  const [selectedClass, setSelectedClass] = useLocalState<ClassKey | null | undefined>(reg.class, (value) => {
    onChange?.({ class: value })
  })

  const [selectedDates, setSelectedDates] = useLocalState<RegistrationDate[] | undefined>(reg.dates, (value) => {
    onChange?.({ dates: value })
  })

  const [selectedReserve, setSelectedReserve] = useLocalState<'' | ReserveChoise | undefined>(reg.reserve, (value) => {
    onChange?.({ reserve: value })
  })

  // Update local state when props change
  // biome-ignore lint/correctness/useExhaustiveDependencies: set* functions need not to be in deps
  useEffect(() => {
    setSelectedClass(reg.class)
    setSelectedDates(reg.dates)
    setSelectedReserve(reg.reserve)
  }, [reg.class, reg.dates, reg.reserve])

  const [filterDates, setFilterDates] = useState<DayKey[]>(() => getInitialFilterDates())

  // Helper functions for date filtering
  const isValidRegistrationDate = useCallback((rd: RegistrationDate) => filterDates.includes(rd.date), [filterDates])

  const datesAndTimes = useMemo(() => regDates.filter(isValidRegistrationDate), [regDates, isValidRegistrationDate])
  const groups = useMemo(
    () => unique(datesAndTimes.map((dt) => dt.time).filter((time): time is RegistrationTime => !!time)),
    [datesAndTimes]
  )

  // UI display flags
  // Whether there is anything to filter, which also drives how the effects below maintain the
  // filter -- so it stays keyed on the class's days, not on the event's.
  const showDatesFilter = dates.length > 1
  // On a multi-day event the registrant must see which day they entered, even when their class
  // runs on a single day and has a single group, leaving nothing to pick. The day is then shown
  // as a disabled field (and in the summary) rather than hidden.
  const eventIsMultiDay = useMemo(() => eventDates(event).length > 1, [event])
  const showDatesAndTimes = groups.length > 1
  const sizeSwitch = showDatesFilter && showDatesAndTimes

  // Error and text display helpers
  const error = errorStates.class ?? errorStates.dates ?? errorStates.reserve
  const datesText = eventIsMultiDay ? reg.dates?.map(getRegDateSummaryLabel).join(' / ') : ''
  const reserveText = reg.reserve ? t(`registration.reserveChoises.${reg.reserve}`) : ''
  const infoText = [getClassLabel(getRegistrationClass(reg, event)), datesText, reserveText].filter(Boolean).join(', ')
  const helperText = error ? t('validation.registration.required', { field: 'classesDetails' }) : infoText

  // Update filter dates when dates change
  useEffect(() => {
    if (!showDatesFilter) {
      const validFilters = filterDates.filter((fd) => dates.includes(fd))
      if (!validFilters.length && dates.length) {
        setFilterDates(dates)
      }
    }
  }, [dates, filterDates, showDatesFilter])

  // Handle class changes
  const updateClassIfNeeded = useCallback((): ClassKey | undefined | null => {
    // Case 1: Override with provided className
    if (className && reg.class !== className) {
      return isEventClass(event, className) ? className : undefined
    }

    // Case 2: Current class is invalid, select first available or undefined
    if (reg.class && !classes.includes(reg.class)) {
      return classes.length > 0 ? classes[0] : undefined
    }

    // Case 3: No class selected but options available
    if (!reg.class && classes.length) {
      return classes[0]
    }

    // No change needed
    return null
  }, [className, reg.class, classes, event])

  // Helper to get valid dates based on class
  const getValidDates = useCallback(
    (classValue?: ClassKey | null) => {
      // datesAndTimes is derived from reg.class, so it is stale only while a class change is
      // pending (classValue set) — then the new class's dates are computed from the event.
      const availableDates = classValue ? registrationDates(event, groups, classValue) : datesAndTimes
      return availableDates.filter(isValidRegistrationDate)
    },
    [event, groups, isValidRegistrationDate, datesAndTimes]
  )

  // Helper to handle date filtering
  const handleDateFiltering = useCallback(
    (currentDates: RegistrationDate[], availableDates: RegistrationDate[]): RegistrationDate[] | undefined => {
      // No dates selected in filter means empty selection
      if (filterDates.length === 0) {
        return []
      }

      // Find dates in filter that aren't in current selection
      const missingFilterDates = filterDates.filter((filterDate) => !currentDates.some((ud) => ud.date === filterDate))

      // No missing dates, no changes needed
      if (!missingFilterDates.length) {
        return undefined
      }

      // Add available dates that match missing filter dates
      const datesToAdd = availableDates.filter((availableDate) => missingFilterDates.includes(availableDate.date))

      return datesToAdd.length ? [...currentDates, ...datesToAdd] : undefined
    },
    [filterDates]
  )

  // Update registration based on changes. A locked class and days stand as stored, even ones the
  // event no longer offers: the participant cannot change them, and the server refuses the change (KOE-1588).
  useEffect(() => {
    if (disabled) return
    const changes: Partial<Registration> = {}

    // Handle class changes
    const newClass = updateClassIfNeeded()
    if (newClass !== null) {
      changes.class = newClass
    }

    // Get valid dates based on class
    const validDates = getValidDates(changes.class)

    const validCurrentDates =
      reg.dates?.filter((rd) => validDates.some((d) => d.date === rd.date && d.time === rd.time)) ?? []

    // Update dates if current selection is invalid
    if (!validCurrentDates.length || validCurrentDates.length !== reg.dates?.length) {
      if (validDates.length) changes.dates = validDates
    }

    // Handle date filtering
    if (showDatesFilter) {
      const currentDates = changes.dates ?? reg.dates ?? []
      const updatedDates = handleDateFiltering(currentDates, validDates)

      if (updatedDates !== undefined) {
        changes.dates = updatedDates
      }
    }

    // Sort dates if needed
    if (changes.dates) {
      changes.dates = sortRegistrationDates(changes.dates)
    }

    // Apply changes
    if (Object.keys(changes).length) {
      onChange?.(changes)
    }
  }, [disabled, getValidDates, handleDateFiltering, onChange, reg.dates, showDatesFilter, updateClassIfNeeded])

  // Event handlers
  const handleClassChange = useCallback((value: ClassKey) => setSelectedClass(value), [setSelectedClass])

  const handleDatesAndTimesChange = useCallback(
    (_e: SyntheticEvent<Element, Event>, value: readonly RegistrationDate[]) => setSelectedDates([...value]),
    [setSelectedDates]
  )

  const handleReserveChange = useCallback(
    (value: '' | ReserveChoise) => {
      // Convert empty string to undefined, otherwise use the value as ReserveChoise
      const reserveValue = value === '' ? undefined : value
      setSelectedReserve(reserveValue)
    },
    [setSelectedReserve]
  )

  return (
    <CollapsibleSection
      title={t('registration.class')}
      border={false}
      error={error}
      helperText={helperText}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Grid container spacing={1}>
        <Grid sx={{ display: event.classes.length === 0 ? 'none' : 'block' }} size={{ md: sizeSwitch ? 6 : 2, xs: 12 }}>
          <AutocompleteSingle
            disableClearable
            disabled={classDisabled || disabled}
            error={errorStates.class}
            helperText={helperTexts.class}
            label={t('registration.class')}
            getOptionLabel={getClassLabel}
            onChange={handleClassChange}
            options={classes}
            value={selectedClass ?? undefined}
          />
        </Grid>
        <Grid size={{ md: sizeSwitch ? 6 : 4, xs: 12 }}>
          <AutocompleteSingle
            disableClearable
            disabled={disabled}
            error={errorStates.reserve}
            helperText={helperTexts.reserve}
            label={t('registration.reserve')}
            onChange={handleReserveChange}
            getOptionLabel={getReserveChoiceLabel}
            options={RESERVE_CHOISES}
            value={selectedReserve}
          />
        </Grid>
        <Grid size={{ md: 6, xs: 12 }} sx={{ display: eventIsMultiDay ? undefined : 'none' }}>
          <AutocompleteMulti
            disabled={disabled || !showDatesFilter}
            error={errorStates.dates || (showDatesFilter && filterDates.length === 0)}
            helperText={t('registration.datesFilterInfo')}
            label={t('registration.datesFilter')}
            onChange={(_, value) => {
              setFilterDates([...value].sort((a, b) => a.localeCompare(b)))
            }}
            isOptionEqualToValue={(o, v) => o === v}
            getOptionLabel={getRegDateLabel}
            options={dates}
            value={filterDates}
          />
        </Grid>
        <Grid size={{ md: 6, xs: 12 }} sx={{ display: showDatesAndTimes ? undefined : 'none' }}>
          <AutocompleteMulti
            disabled={disabled}
            error={errorStates.dates}
            helperText={t('registration.datesInfo')}
            label={t('registration.dates')}
            onChange={handleDatesAndTimesChange}
            isOptionEqualToValue={(o, v) => o.date === v.date && o.time === v.time}
            getOptionLabel={getRegDateTimeLabel}
            options={datesAndTimes}
            value={selectedDates}
          />
        </Grid>
      </Grid>
    </CollapsibleSection>
  )
}
