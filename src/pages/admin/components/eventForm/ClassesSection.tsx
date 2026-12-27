import type { TFunction } from 'i18next'
import type { SyntheticEvent } from 'react'
import type { ClassKey, DeepPartial, DogEvent, EventClass, EventType, Patch, RegistrationClass } from '@/types'
import type { SectionProps, TrialClassesEvent } from './types'
import Grid from '@mui/material/Grid'
import { memo, useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { eachDay } from '@/lib/day'
import { applySingleDayNowtGroups, hasEntries as eventHasEntries, formatTypeOf, isOfficialEventType } from '@/lib/event'
import CollapsibleSection from '@/pages/components/CollapsibleSection'
import { getTypeClasses } from './classes'
import { EventDates } from './classesSection/EventDates'
import EventFormPlaces from './classesSection/EventFormPlaces'
import { useClassesWithinEventDays } from './classesSection/useClassesWithinEventDays'
import EventClasses from './components/EventClasses'
import OwnClassesEditor from './components/OwnClassesEditor'
import { classlessDays } from './places'

interface Props extends Readonly<Omit<SectionProps, 'event'>> {
  readonly event: TrialClassesEvent
  readonly eventTypeClasses?: Readonly<Record<string, readonly RegistrationClass[]>>
  readonly selectedEventType?: EventType
  /**
   * The classes the event's registrations are in, cancelled ones too (KOE-674): the save refuses to take
   * one away, and the class days' entry counts leave the cancelled out.
   */
  readonly enteredClasses?: readonly string[]
}

/**
 * What the trial runs in one place: its classes (KOE-1766), its groups and its places (KOE-1788). The
 * classes are the official ones by day, and for an unofficial trial the classes of its own. A trial runs
 * one or the other, so with own classes the official ones are empty and cannot be chosen (KOE-1768): an
 * own class may be coded ALO, and would read as the official one. A trial that can have no classes is
 * offered none, unless it holds some already, and its section is titled by the places.
 */
function ClassesSection({
  disabled,
  enteredClasses,
  errorStates,
  errors,
  event,
  eventTypeClasses,
  fields,
  helperTexts,
  onChange,
  onOpenChange,
  open,
  selectedEventType,
}: Props) {
  const { t } = useTranslation()
  const { classes, endDate, eventType, ownClasses, startDate } = event
  useClassesWithinEventDays(event, onChange)
  // The classes on offer are the format's: an unofficial trial following NOWT runs NOWT's (KOE-1718).
  const formatType = formatTypeOf(event)
  const handleClassesChange = useCallback(
    (values: readonly DeepPartial<EventClass>[], change?: Pick<Patch<DogEvent>, 'ownClasses'>) =>
      onChange?.({ ...change, classes: applySingleDayNowtGroups(formatType, startDate, endDate, values) }),
    [endDate, formatType, onChange, startDate]
  )

  const typeClasses = eventType ? getTypeClasses(formatType, eventTypeClasses, event.mockTrial) : []
  const mayHaveOwnClasses = !!eventType && !isOfficialEventType(eventType, selectedEventType?.official)
  const showClasses = !!typeClasses.length || mayHaveOwnClasses || !!classes.length

  const hasOwnClasses = !!ownClasses?.length
  const groupsError = classesGroupsError(errors, t)
  const error = !!errorStates?.classes || !!errorStates?.ownClasses || !!errorStates?.places || !!groupsError
  const warning = classDaysMissingText(event, t)

  return (
    <CollapsibleSection
      title={t(showClasses ? 'event.classesSectionTitle' : 'event.placesSectionTitle')}
      open={open}
      onOpenChange={onOpenChange}
      error={error}
      helperText={error ? t('validation.event.errors') : undefined}
    >
      <Grid container spacing={1} sx={{ maxWidth: 900 }}>
        {showClasses && (
          <Grid sx={{ width: 600 }}>
            {hasOwnClasses ? (
              <EventClasses
                id="class"
                disabled
                eventStartDate={startDate}
                eventEndDate={endDate}
                helperTexts={{ classes: t('event.ownClasses.replaceOfficial') }}
                value={[]}
                classes={[]}
                label={t('event.classes')}
              />
            ) : (
              <EventClasses
                id="class"
                disabled={disabled}
                eventStartDate={startDate}
                eventEndDate={endDate}
                required={fields?.required.classes}
                errorStates={errorStates}
                helperTexts={helperTexts}
                requiredState={fields?.state.classes}
                value={classes}
                classes={eventClassOptions(event, typeClasses)}
                label={t('event.classes')}
                showCount
                warning={warning}
                onChange={(_e: SyntheticEvent, values) => handleClassesChange(values)}
              />
            )}
          </Grid>
        )}
        {(mayHaveOwnClasses || hasOwnClasses) && (
          <Grid sx={{ width: '100%' }}>
            <OwnClassesEditor
              disabled={disabled}
              event={event}
              enteredClasses={enteredClasses}
              hasEntries={eventHasEntries(event)}
              onChange={({ classes, ownClasses }) => handleClassesChange(classes, { ownClasses })}
              warning={warning}
            />
          </Grid>
        )}
        <Grid sx={{ width: '100%' }}>
          <EventDates
            disabled={disabled}
            event={event}
            eventTypeClasses={eventTypeClasses?.[formatType ?? '']}
            invalidClasses={groupsError?.classes}
            invalidClassesHelperText={groupsError?.text}
            onChange={onChange}
          />
        </Grid>
        <Grid sx={{ width: '100%' }}>
          <EventFormPlaces disabled={disabled} event={event} helperTexts={helperTexts} onChange={onChange} />
        </Grid>
      </Grid>
    </CollapsibleSection>
  )
}

export default memo(ClassesSection)

/** The classes left without a group they need and what to tell of it, shown beside the groups of each. */
function classesGroupsError(errors: SectionProps['errors'], t: TFunction) {
  const error = errors?.find((validationError) => validationError && validationError.key === 'classesGroups')
  return error ? { classes: error.opts.list, text: t(`validation.event.${error.key}`, error.opts) } : undefined
}

function eventClassOptions(event: TrialClassesEvent, typeClasses: readonly ClassKey[]) {
  const result: EventClass[] = []
  for (const date of eachDay(event.startDate, event.endDate)) {
    result.push(
      ...typeClasses.map((c) => ({
        class: c,
        date,
      }))
    )
  }
  return result
}

/**
 * The days of a longer trial without a class, told under the classes (KOE-1756): no one can enter for
 * them. A warning, not an error, since the save and the publishing take the trial as it is.
 */
function classDaysMissingText(event: Parameters<typeof classlessDays>[0], t: TFunction): string | undefined {
  const days = classlessDays(event)
  if (days.length === 0) return undefined

  const list = days.map((date) => t('dateFormat.wdshort', { date })).join(', ')
  return t('event.classDaysMissing', { count: days.length, list })
}
