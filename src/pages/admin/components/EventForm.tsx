import type { Theme } from '@mui/material'
import type { DogEvent, EventState, Patch } from '@/types'
import type {
  BasicInfoEvent,
  EntryEvent,
  JudgesEvent,
  PartialEvent,
  PaymentEvent,
  SectionSlice,
  TrialClassesEvent,
} from './eventForm/types'
import Cancel from '@mui/icons-material/Cancel'
import Save from '@mui/icons-material/Save'
import { useMediaQuery } from '@mui/material'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Stack from '@mui/material/Stack'
import { atom, useAtomValue } from 'jotai'
import { useCallback, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { daysBetween } from '@/lib/day'
import { objectsDiffer } from '@/lib/diff'
import {
  datesFollowingDays,
  followTrialDays,
  formatTypeOf,
  getEventSeason,
  isEventOver,
  placesFollowingDays,
  shiftStations,
  shiftTeamDays,
} from '@/lib/event'
import { allMaybe } from '@/lib/maybePromise'
import { hasEarlyBirdPrice } from '@/lib/payment'
import { merge, withTimeout } from '@/lib/utils'
import { AsyncButton } from '../../components/AsyncButton'
import AutocompleteSingle from '../../components/AutocompleteSingle'
import {
  adminActiveEventTypesAtom,
  adminActiveJudgesAtom,
  adminEventEnteredClassesAtom,
  adminEventOfficialFormatLockedAtom,
  adminEventPaymentLockedAtom,
  adminEventTypeClassesAtom,
  adminLocationNamesAtom,
  adminUserOrganizersAtom,
  adminUsersAtom,
} from '../state'
import AdditionalInfoSection from './eventForm/AdditionalInfoSection'
import BasicInfoSection from './eventForm/BasicInfoSection'
import ClassesSection from './eventForm/ClassesSection'
import ContactInfoSection from './eventForm/ContactInfoSection'
import EntrySection from './eventForm/EntrySection'
import HeadquartersSection from './eventForm/HeadquartersSection'
import JudgesSection from './eventForm/JudgesSection'
import KcIdSection from './eventForm/KcIdSection'
import PaymentSection from './eventForm/PaymentSection'
import { requiredFields, validateEvent } from './eventForm/validation'

interface Props {
  readonly event: DogEvent
  readonly changes?: Patch<DogEvent>
  readonly canSave?: boolean
  readonly disabled?: boolean
  readonly onSave?: () => Promise<void>
  readonly onCancel?: () => void
  readonly onChange?: (event: Patch<DogEvent>) => void
}

const SELECTABLE_EVENT_STATES: EventState[] = ['draft', 'tentative', 'confirmed', 'cancelled']

/**
 * What the event keeps by day follows a change of its days on the form (`followTrialDays`), in place on
 * `next`. The day groups and the places per day are the form's own, shown and edited on it, so they
 * follow here for every event, as the classes do (KOE-1752); the save carries them on the new days, and
 * the day groups' defaults (`EventGroups`) fill only a day added. An event not yet saved, a copy, has no
 * stored posts or counted days for the save to move: they move here with the start too (KOE-1741,
 * KOE-1752). A saved event's posts and counted days are moved by the save.
 */
const followDays = (event: DogEvent, next: DogEvent) => {
  const follow = followTrialDays(event, next)
  if (next.dates) next.dates = datesFollowingDays(next.dates, follow, true)
  if (next.placesPerDay) next.placesPerDay = placesFollowingDays(next.placesPerDay, follow, true)
  if (event.id || next.startDate === event.startDate) return
  const shift = daysBetween(event.startDate, next.startDate)
  if (event.stations?.length) next.stations = shiftStations(event.stations, shift)
  if (event.teamCompetition) next.teamCompetition = shiftTeamDays(event.teamCompetition, shift)
}

/**
 * The form renders nothing until every list it offers has loaded, so this load must end one way or
 * the other. The requests underneath it all have their own timeouts, but a dependency that answers
 * neither -- a stalled browser cache, say -- left the page showing its spinner for as long as the
 * secretary was willing to look at it, with nothing in the console and nothing to retry (KOE-1463).
 * The cap is well past the slowest load that can still succeed: every request times out at 10 s and
 * a read is retried once.
 */
const OPTIONS_TIMEOUT_MS = 30_000
// Not an `async` getter: that returns a new Promise on every call, and a list that changed under
// the form, after a refreshed id token, would then suspend it and swap it for its Suspense fallback.
const eventFormOptionsAtom = atom((get) => {
  const options = allMaybe([
    get(adminActiveEventTypesAtom),
    get(adminActiveJudgesAtom),
    get(adminEventTypeClassesAtom),
    get(adminUsersAtom),
    get(adminUserOrganizersAtom),
    get(adminLocationNamesAtom),
  ])
  return options instanceof Promise
    ? withTimeout(options, OPTIONS_TIMEOUT_MS, 'loading the event form options')
    : options
})

export default function EventForm({ event, changes, canSave, disabled, onSave, onCancel, onChange }: Props) {
  const { t } = useTranslation()
  const md = useMediaQuery((theme: Theme) => theme.breakpoints.up('md'))
  const [activeEventTypes, activeJudges, eventTypeClasses, users, organizers, locations] =
    useAtomValue(eventFormOptionsAtom)
  // The event's registrations lock its payment terms, as PutEvent does (KOE-1568).
  const paymentLocked = useAtomValue(adminEventPaymentLockedAtom(event.id ?? ''))
  // A turn or a result locks the official type an unofficial trial follows, as PutEvent does (KOE-1718).
  const officialFormatLocked = useAtomValue(adminEventOfficialFormatLockedAtom(event.id ?? ''))
  const entryStartLocked = paymentLocked && hasEarlyBirdPrice(event)
  // The classes the registrations are in, cancelled ones too, which PutEvent keeps (KOE-674).
  const enteredClasses = useAtomValue(adminEventEnteredClassesAtom(event.id ?? ''))
  const [errors, setErrors] = useState(event ? validateEvent(event, { enteredClasses, judges: activeJudges }) : [])
  const [open, setOpen] = useState<{ [key: string]: boolean | undefined }>({
    basic: true,
    classes: md,
    contact: md,
    entry: md,
    hq: md,
    info: md,
    judges: md,
    kcId: md,
    payment: md,
  })
  const valid = errors.length === 0
  const allDisabled = disabled || (isEventOver(event) && !!event.id && event.state !== 'draft')
  const stateDisabled = allDisabled || !SELECTABLE_EVENT_STATES.includes(event.state ?? 'draft')
  // requiredFields only depends on event.state/eventType, so it rarely actually changes even
  // though `event` gets a new reference on every edit. Keep the previous reference when the
  // computed value is unchanged so memoized sections below don't re-render needlessly.
  const fieldsRef = useRef<ReturnType<typeof requiredFields>>(undefined)
  const nextFields = useMemo(() => requiredFields(event), [event])
  if (!fieldsRef.current || objectsDiffer(fieldsRef.current, nextFields)) {
    fieldsRef.current = nextFields
  }
  const fields = fieldsRef.current
  const officials = useMemo(() => users.filter((u) => u.officer), [users])
  const secretaries = useMemo(
    () =>
      event.organizer?.id ? users.filter((u) => !!u.officer || !!u.roles?.[event.organizer?.id ?? '']) : officials,
    [event.organizer?.id, officials, users]
  )
  const selectedEventType = useMemo(
    () => activeEventTypes?.find((et) => et.eventType === event.eventType),
    [activeEventTypes, event.eventType]
  )
  const eventTypeNames = useMemo(() => activeEventTypes.map((et) => et.eventType), [activeEventTypes])
  const officialEventTypes = useMemo(
    () => activeEventTypes.filter((et) => et.official).map((et) => et.eventType),
    [activeEventTypes]
  )
  // The classes of the format the trial runs by: an unofficial trial following NOWT has NOWT's (KOE-1718).
  const formatType = formatTypeOf(event)
  const selectedEventTypeClasses = useMemo(() => eventTypeClasses?.[formatType], [formatType, eventTypeClasses])

  // Narrow slices of `event` for the sections below, memoized by the specific fields each
  // section actually reads. `event`'s sub-fields keep their previous reference when untouched
  // (see lib/utils#merge), so these only produce a new object when a relevant field changes —
  // letting the memoized sections skip re-rendering on unrelated edits.
  const basicInfoEvent = useMemo(
    (): SectionSlice<BasicInfoEvent> => ({
      classes: event.classes,
      contactInfo: event.contactInfo,
      dates: event.dates,
      endDate: event.endDate,
      entries: event.entries,
      entryEndDate: event.entryEndDate,
      entryStartDate: event.entryStartDate,
      eventType: event.eventType,
      // The exercises' own scoring goes when the trial stops following NOWT (KOE-1736).
      exerciseScoring: event.exerciseScoring,
      id: event.id,
      judges: event.judges,
      kcEvent: event.kcEvent,
      kcGuid: event.kcGuid,
      kcId: event.kcId,
      location: event.location,
      mockTrial: event.mockTrial,
      name: event.name,
      names: event.names,
      official: event.official,
      officialFormat: event.officialFormat,
      organizer: event.organizer,
      ownClasses: event.ownClasses,
      placesPerDay: event.placesPerDay,
      retrieveType: event.retrieveType,
      secretary: event.secretary,
      startDate: event.startDate,
      teamCompetition: event.teamCompetition,
    }),
    [
      event.classes,
      event.contactInfo,
      event.dates,
      event.endDate,
      event.entries,
      event.entryEndDate,
      event.entryStartDate,
      event.eventType,
      event.exerciseScoring,
      event.id,
      event.judges,
      event.kcEvent,
      event.kcGuid,
      event.kcId,
      event.location,
      event.mockTrial,
      event.name,
      event.names,
      event.official,
      event.officialFormat,
      event.organizer,
      event.ownClasses,
      event.placesPerDay,
      event.retrieveType,
      event.secretary,
      event.startDate,
      event.teamCompetition,
    ]
  )
  const classesEvent = useMemo(
    (): SectionSlice<TrialClassesEvent> => ({
      classes: event.classes,
      endDate: event.endDate,
      entries: event.entries,
      eventType: event.eventType,
      mockTrial: event.mockTrial,
      officialFormat: event.officialFormat,
      ownClasses: event.ownClasses,
      startDate: event.startDate,
    }),
    [
      event.classes,
      event.endDate,
      event.entries,
      event.eventType,
      event.mockTrial,
      event.officialFormat,
      event.ownClasses,
      event.startDate,
    ]
  )
  const judgesEvent = useMemo(
    (): SectionSlice<JudgesEvent> => ({
      classes: event.classes,
      endDate: event.endDate,
      eventType: event.eventType,
      judges: event.judges,
      mockTrial: event.mockTrial,
      officialFormat: event.officialFormat,
      // The classes a judge judges are listed in the event's order (KOE-674).
      ownClasses: event.ownClasses,
      startDate: event.startDate,
    }),
    [
      event.classes,
      event.endDate,
      event.eventType,
      event.judges,
      event.mockTrial,
      event.officialFormat,
      event.ownClasses,
      event.startDate,
    ]
  )
  const entryEvent = useMemo(
    (): SectionSlice<EntryEvent> => ({
      classes: event.classes,
      createdAt: event.createdAt,
      dates: event.dates,
      endDate: event.endDate,
      entryEndDate: event.entryEndDate,
      entryStartDate: event.entryStartDate,
      eventType: event.eventType,
      officialFormat: event.officialFormat,
      // The places and the entry times list the classes in the event's order (KOE-674).
      ownClasses: event.ownClasses,
      places: event.places,
      placesPerDay: event.placesPerDay,
      priority: event.priority,
      restrictions: event.restrictions,
      startDate: event.startDate,
    }),
    [
      event.classes,
      event.createdAt,
      event.dates,
      event.endDate,
      event.entryEndDate,
      event.entryStartDate,
      event.eventType,
      event.officialFormat,
      event.ownClasses,
      event.places,
      event.placesPerDay,
      event.priority,
      event.restrictions,
      event.startDate,
    ]
  )
  const paymentEvent = useMemo(
    (): SectionSlice<PaymentEvent> => ({
      cost: event.cost,
      costMember: event.costMember,
      entryStartDate: event.entryStartDate,
      paymentTime: event.paymentTime,
    }),
    [event.cost, event.costMember, event.entryStartDate, event.paymentTime]
  )
  const entryDatesChanged = useMemo(
    () => !!changes && ('entryStartDate' in changes || 'entryEndDate' in changes),
    [changes]
  )

  // handleChange is passed as `onChange` to every memoized section below, so it must stay
  // referentially stable across keystrokes. Reading `event` through a ref (instead of a
  // dependency) keeps the callback identity stable even though `event` itself changes on
  // every edit.
  const eventRef = useRef(event)
  eventRef.current = event

  const handleChange = useCallback(
    (props: Patch<DogEvent>) => {
      const event = eventRef.current
      if (!event) {
        return
      }
      const newState = merge<DogEvent>(event, props)

      // Owerwriting props that should not be merged
      if (props.placesPerDay) {
        // Need to typecast because of DeepPartial usage
        newState.placesPerDay = props.placesPerDay as Record<string, number>
      }
      if (props.cost) {
        newState.cost = props.cost as DogEvent['cost']
      }
      if (props.costMember) {
        newState.costMember = props.costMember as DogEvent['costMember']
      }
      // Keep season in sync with startDate year
      if (props.startDate) {
        newState.season = getEventSeason(newState.startDate)
      }
      if (props.startDate || props.endDate) followDays(event, newState)
      // The next change merges into this one, even when it comes before the form renders again: two
      // debounced fields delivering back to back, or a click landing before the render (KOE-1483).
      eventRef.current = newState

      // Keep the previous errors reference when nothing actually changed, so the errorStates/
      // helperTexts memo below (and any memoized section relying on them) can skip recomputing.
      setErrors((prev) => {
        const next = validateEvent(newState, { enteredClasses, judges: activeJudges })
        return objectsDiffer(prev, next) ? next : prev
      })
      onChange?.(newState)
    },
    [activeJudges, enteredClasses, onChange]
  )

  const handleOpenChange = useCallback(
    (id: keyof typeof open, value: boolean) => {
      const newState = md
        ? {
            ...open,
            [id]: value,
          }
        : {
            basic: false,
            classes: false,
            contact: false,
            entry: false,
            hq: false,
            info: false,
            judges: false,
            kcId: false,
            payment: false,
            [id]: value,
          }
      setOpen(newState)
    },
    [md, open]
  )
  const getStateLabel = useCallback((o: EventState): string => t(`event.states.${o}`), [t])
  const handleStateChange = useCallback(
    (value: NonNullable<EventState>) => handleChange({ state: value || undefined }),
    [handleChange]
  )
  const handleBasicOpenChange = useCallback((value: boolean) => handleOpenChange('basic', value), [handleOpenChange])
  const handleClassesOpenChange = useCallback(
    (value: boolean) => handleOpenChange('classes', value),
    [handleOpenChange]
  )
  const handleJudgesOpenChange = useCallback((value: boolean) => handleOpenChange('judges', value), [handleOpenChange])
  const handleKcIdOpenChange = useCallback((value: boolean) => handleOpenChange('kcId', value), [handleOpenChange])
  const handleEntryOpenChange = useCallback((value: boolean) => handleOpenChange('entry', value), [handleOpenChange])
  const handlePaymentOpenChange = useCallback(
    (value: boolean) => handleOpenChange('payment', value),
    [handleOpenChange]
  )
  const handleHQOpenChange = useCallback((value: boolean) => handleOpenChange('hq', value), [handleOpenChange])
  const handleContactOpenChange = useCallback(
    (value: boolean) => handleOpenChange('contact', value),
    [handleOpenChange]
  )
  const handleInfoOpenChange = useCallback((value: boolean) => handleOpenChange('info', value), [handleOpenChange])

  const { errorStates, helperTexts } = useMemo(() => {
    const errorStates: { [Property in keyof PartialEvent]?: boolean } = {}
    const helperTexts: { [Property in keyof PartialEvent]?: string } = {}
    for (const error of errors) {
      // classesGroups is shown per class in the entry section, which is the only place it can be
      // fixed. The class picker in the classes section has no groups to select, so leave it out of there.
      if (error.key === 'classesGroups') continue
      helperTexts[error.opts.field] = t(`validation.event.${error.key}`, error.opts)
      errorStates[error.opts.field] = true
    }
    return { errorStates, helperTexts }
  }, [errors, t])

  return (
    <Paper
      elevation={2}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        flexGrow: 1,
        maxHeight: '100%',
        maxWidth: '100%',
        overflow: 'auto',
      }}
    >
      <Box sx={{ p: 1 }}>
        <AutocompleteSingle
          disabled={stateDisabled}
          disableClearable
          getOptionLabel={getStateLabel}
          label={t('event.state')}
          onChange={handleStateChange}
          options={SELECTABLE_EVENT_STATES}
          sx={{ width: 200 }}
          value={event?.state ?? 'draft'}
        />
      </Box>

      <Box
        sx={{
          '& .MuiInputBase-root': { bgcolor: 'background.default' },
          bgcolor: 'background.form',
          overflow: 'auto',
          pb: 0.5,
          // Holds text hidden for screen readers, which is absolutely positioned: in the event details
          // dialog it would otherwise stretch the dialog paper into a second scroll bar (KOE-1758).
          position: 'relative',
        }}
      >
        <BasicInfoSection
          disabled={allDisabled}
          enteredClasses={enteredClasses}
          errorStates={errorStates}
          event={basicInfoEvent}
          eventTypeClasses={eventTypeClasses}
          eventTypes={eventTypeNames}
          fields={fields}
          helperTexts={helperTexts}
          locations={locations}
          officialEventTypes={officialEventTypes}
          officialFormatLocked={officialFormatLocked}
          officials={officials}
          onChange={handleChange}
          onOpenChange={handleBasicOpenChange}
          open={open.basic}
          organizers={organizers}
          secretaries={secretaries}
          selectedEventType={selectedEventType}
        />
        <ClassesSection
          disabled={allDisabled}
          enteredClasses={enteredClasses}
          errorStates={errorStates}
          event={classesEvent}
          eventTypeClasses={eventTypeClasses}
          fields={fields}
          helperTexts={helperTexts}
          onChange={handleChange}
          onOpenChange={handleClassesOpenChange}
          open={open.classes}
          selectedEventType={selectedEventType}
        />
        <KcIdSection
          disabled={allDisabled}
          errorStates={errorStates}
          event={basicInfoEvent}
          fields={fields}
          onChange={handleChange}
          onOpenChange={handleKcIdOpenChange}
          open={open.kcId}
        />
        <JudgesSection
          disabled={allDisabled}
          errorStates={errorStates}
          event={judgesEvent}
          fields={fields}
          helperTexts={helperTexts}
          judges={activeJudges}
          onChange={handleChange}
          onOpenChange={handleJudgesOpenChange}
          open={open.judges}
          selectedEventType={selectedEventType}
        />
        <EntrySection
          disabled={allDisabled}
          entryDatesChanged={entryDatesChanged}
          entryStartLocked={entryStartLocked}
          errorStates={errorStates}
          errors={errors}
          event={entryEvent}
          eventTypeClasses={selectedEventTypeClasses}
          fields={fields}
          helperTexts={helperTexts}
          onChange={handleChange}
          onOpenChange={handleEntryOpenChange}
          open={open.entry}
        />
        <PaymentSection
          disabled={allDisabled}
          errorStates={errorStates}
          event={paymentEvent}
          errors={errors}
          fields={fields}
          locked={paymentLocked}
          onChange={handleChange}
          onOpenChange={handlePaymentOpenChange}
          open={open.payment}
        />
        <HeadquartersSection
          disabled={allDisabled}
          errorStates={errorStates}
          headquarters={event.headquarters}
          fields={fields}
          helperTexts={helperTexts}
          onChange={handleChange}
          onOpenChange={handleHQOpenChange}
          open={open.hq}
        />
        <ContactInfoSection
          disabled={allDisabled}
          error={errorStates.contactInfo}
          contactInfo={event.contactInfo}
          official={event.official}
          secretary={event.secretary}
          helperText={helperTexts.contactInfo}
          onChange={handleChange}
          onOpenChange={handleContactOpenChange}
          open={open.contact}
        />
        <AdditionalInfoSection
          disabled={allDisabled}
          description={event.description}
          descriptions={event.descriptions}
          onChange={handleChange}
          onOpenChange={handleInfoOpenChange}
          open={open.info}
        />
      </Box>

      <Stack
        spacing={1}
        direction="row"
        sx={{
          borderColor: '#bdbdbd',
          borderTop: '1px solid',
          justifyContent: 'flex-end',
          p: 1,
        }}
      >
        <AsyncButton
          color="primary"
          disabled={!canSave || !valid || allDisabled}
          startIcon={<Save />}
          variant="contained"
          onClick={onSave}
        >
          {t('save')}
        </AsyncButton>
        <Button startIcon={<Cancel />} variant="outlined" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </Stack>
    </Paper>
  )
}
