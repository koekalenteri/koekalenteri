import type { SyntheticEvent } from 'react'
import type { Priority } from '@/lib/priority'
import type { DayValue } from '@/pages/components/DateRange'
import type { EntryEvent, SectionProps } from './types'
import FormHelperText from '@mui/material/FormHelperText'
import Grid from '@mui/material/Grid'
import { memo, useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { dayOf, TIME_ZONE } from '@/lib/day'
import { isDevEnv } from '@/lib/env'
import { defaultEntryEndDate, defaultEntryStartDate } from '@/lib/event'
import { getPrioritySort, PRIORITY, priorityValuesToPriority, RESTRICTION } from '@/lib/priority'
import AutocompleteMulti from '@/pages/components/AutocompleteMulti'
import CollapsibleSection from '@/pages/components/CollapsibleSection'
import DateRange from '@/pages/components/DateRange'

interface Props extends Readonly<Omit<SectionProps, 'changes' | 'errors' | 'event'>> {
  readonly event: EntryEvent
  readonly entryDatesChanged?: boolean
  /** The early-bird rate counts from the entry start, and the event has registrations (KOE-1568). */
  readonly entryStartLocked?: boolean
}

function EntrySection(props: Props) {
  const { t } = useTranslation(['translation', 'breed'])
  const { disabled, entryDatesChanged, entryStartLocked, event, fields, helperTexts, onChange, onOpenChange, open } =
    props
  const prioritySort = getPrioritySort(t)
  const datesError = helperTexts?.entryStartDate ?? helperTexts?.entryEndDate
  const eventPriority = useMemo(
    () => priorityValuesToPriority(event.priority).sort(prioritySort),
    [event.priority, prioritySort]
  )
  const sortedPriorities = useMemo(() => PRIORITY.slice().sort(prioritySort), [prioritySort])
  const eventRestrictions = useMemo(
    () => priorityValuesToPriority(event.restrictions, RESTRICTION).sort(prioritySort),
    [event.restrictions, prioritySort]
  )
  const sortedRestrictions = useMemo(() => RESTRICTION.slice().sort(prioritySort), [prioritySort])
  const allowPastRegistrationDates = isDevEnv()
  // The range and the event speak days (KOE-1547); the event was created at a moment, read as its Finnish day.
  const registrationStartDay = allowPastRegistrationDates ? undefined : dayOf(event.createdAt ?? new Date(), TIME_ZONE)
  const eventStartDay = event.startDate
  const registrationDateRange = useMemo(
    () => ({ end: eventStartDay, start: registrationStartDay }),
    [eventStartDay, registrationStartDay]
  )
  const hasPastRegistrationDate = useMemo(() => {
    const today = dayOf(new Date(), TIME_ZONE)
    return (
      (!!event.entryStartDate && event.entryStartDate < today) || (!!event.entryEndDate && event.entryEndDate < today)
    )
  }, [event.entryEndDate, event.entryStartDate])

  // The range hands back both days on every change; a cleared one is none.
  const handleDateChange = useCallback(
    (start: DayValue, end: DayValue) =>
      onChange?.({
        entryEndDate: end ?? undefined,
        entryStartDate: start ?? undefined,
      }),
    [onChange]
  )
  const handlePriorityChange = useCallback(
    (_e: SyntheticEvent<Element, Event>, value: readonly Priority[]) =>
      onChange?.({ priority: value.map((p) => p.value) }),
    [onChange]
  )
  const handleRestrictionsChange = useCallback(
    (_e: SyntheticEvent<Element, Event>, value: readonly Priority[]) =>
      onChange?.({ restrictions: value.map((p) => p.value) }),
    [onChange]
  )

  return (
    <CollapsibleSection
      title={t('event.entrySectionTitle')}
      open={open}
      onOpenChange={onOpenChange}
      error={!!datesError}
      helperText={datesError ? t('validation.event.errors') : ''}
    >
      <Grid
        container
        spacing={1}
        sx={{
          maxWidth: 900,
        }}
      >
        <Grid
          sx={{
            width: '100%',
          }}
        >
          <DateRange
            startDisabled={disabled || entryStartLocked}
            startHelperText={entryStartLocked ? t('event.entryStartLockedReason') : undefined}
            startLabel={t('event.entryStart')}
            endLabel={t('event.entryEnd')}
            start={event.entryStartDate ?? null}
            defaultStart={defaultEntryStartDate(event.startDate)}
            end={event.entryEndDate ?? null}
            endDisabled={disabled}
            defaultEnd={defaultEntryEndDate(event.startDate)}
            range={registrationDateRange}
            required={fields?.required.entryStartDate ?? fields?.required.entryEndDate}
            onChange={handleDateChange}
          />
          <FormHelperText error>{datesError}</FormHelperText>
          {allowPastRegistrationDates && entryDatesChanged && hasPastRegistrationDate && (
            <FormHelperText>{t('event.entryInPastDevOnly')}</FormHelperText>
          )}
        </Grid>
        <Grid
          sx={{
            width: '100%',
          }}
        >
          <AutocompleteMulti
            disabled={disabled}
            disablePortal
            groupBy={(o) => t(o.group)}
            isOptionEqualToValue={(o, v) => o?.value === v?.value}
            getOptionLabel={(o) => t(o.name)}
            options={sortedPriorities}
            onChange={handlePriorityChange}
            value={eventPriority}
            label={t('event.priority')}
          />
        </Grid>
        <Grid
          sx={{
            width: '100%',
          }}
        >
          <AutocompleteMulti
            disabled={disabled}
            disablePortal
            groupBy={(o) => t(o.group)}
            isOptionEqualToValue={(o, v) => o?.value === v?.value}
            getOptionLabel={(o) => t(o.name)}
            options={sortedRestrictions}
            onChange={handleRestrictionsChange}
            value={eventRestrictions}
            label={t('event.restrictions')}
          />
        </Grid>
      </Grid>
    </CollapsibleSection>
  )
}

export default memo(EntrySection)
