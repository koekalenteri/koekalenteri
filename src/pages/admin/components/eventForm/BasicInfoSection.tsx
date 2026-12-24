import type { TFunction } from 'i18next'
import type { ChangeEvent } from 'react'
import type { DayValue } from '@/pages/components/DateRange'
import type {
  DayKey,
  DogEvent,
  EventClass,
  EventType,
  Language,
  Organizer,
  Patch,
  Person,
  RegistrationClass,
  RetrieveType,
  User,
} from '@/types'
import type { BasicInfoEvent, PartialEvent, SectionProps } from './types'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Grid from '@mui/material/Grid'
import TextField from '@mui/material/TextField'
import { memo, useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocalState } from '@/hooks/useLocalState'
import { addDays, daysBetween } from '@/lib/day'
import {
  applySingleDayNowtGroups,
  defaultEntryEndDate,
  defaultEntryStartDate,
  EVENT_TRANSLATION_LANGUAGES,
  hasEntries as eventHasEntries,
  formatTypeOf,
  hasMockTrialChoice,
  hasRetrieveTypeChoice,
  isClassShapeChange,
  isDetaultEntryEndDate,
  isDetaultEntryStartDate,
  isMockTrialClass,
  isOfficialEventType,
  mayAskTeam,
  OFFICIAL_EVENT_TYPES,
  ownClassCodes,
  requiresRetrieveType,
  withoutTeamQuestion,
} from '@/lib/event'
import { enteredClassCodes } from '@/lib/eventClass'
import { hasOwnExerciseScoring } from '@/lib/exerciseScoring'
import { isRegistrationClass } from '@/lib/registration'
import CollapsibleSection from '@/pages/components/CollapsibleSection'
import DateRange from '@/pages/components/DateRange'
import { getRuleDate } from '@/rules'
import { OFFICIAL_FORMATS } from '@/types'
import RetrieveTypeChoice from './basicInfoSection/RetrieveTypeChoice'
import { getTypeClasses } from './classes'
import EventProperty from './components/EventProperty'
import { withTrialDays } from './components/ownClassRows'

export interface Props extends Readonly<Omit<SectionProps, 'event'>> {
  readonly event: BasicInfoEvent
  readonly eventTypes?: string[]
  readonly eventTypeClasses?: Readonly<Record<string, readonly RegistrationClass[]>>
  readonly locations?: string[]
  /** The event types flagged official: a type picked on the form is not yet `selectedEventType`. */
  readonly officialEventTypes?: readonly string[]
  readonly officials?: User[]
  readonly organizers?: Organizer[]
  readonly secretaries?: User[]
  readonly selectedEventType?: EventType
  /** A post has run a turn or a dog has a result: the official type followed stays (KOE-1718). */
  readonly officialFormatLocked?: boolean
  /**
   * The classes the event's registrations are in, cancelled ones too (KOE-674): the save refuses to take
   * one away, and the class days' entry counts leave the cancelled out.
   */
  readonly enteredClasses?: readonly string[]
}

/** A stable default for `useLocalState`, so its initial-value effect does not fire on every render. */
const EMPTY_TRANSLATIONS: Partial<Record<Language, string>> = {}

function BasicInfoSection({
  disabled,
  event,
  errorStates,
  helperTexts,
  fields,
  eventTypes,
  eventTypeClasses,
  locations,
  officialEventTypes,
  officials,
  open,
  onOpenChange,
  organizers,
  onChange,
  secretaries,
  selectedEventType,
  officialFormatLocked = false,
  enteredClasses,
}: Props) {
  const { t } = useTranslation()
  const error =
    (errorStates &&
      (errorStates.startDate ||
        errorStates.endDate ||
        errorStates.kcId ||
        errorStates.eventType ||
        errorStates.organizer ||
        errorStates.location ||
        errorStates.official ||
        errorStates.retrieveType ||
        errorStates.secretary)) ||
    false
  const helperText = error
    ? t('validation.event.errors')
    : t('validation.event.effectiveRules', { date: getRuleDate(event.startDate) })
  const availableOfficials = useMemo(
    () =>
      officials?.filter(
        (o) =>
          !selectedEventType?.official ||
          !event.eventType ||
          (Array.isArray(o.officer) && o.officer.includes(event.eventType))
      ) ?? [],
    [event.eventType, officials, selectedEventType?.official]
  )
  // Without an organizer the secretary list holds the officials only (EventForm): say what to do
  // instead of showing "required" or an empty list (KOE-1473).
  const secretaryGuidance = !event.organizer?.id && !disabled ? t('event.secretaryRequiresOrganizer') : undefined
  const hasEntries = eventHasEntries(event)
  // The type is kept once there are entries, by the event's count or its class days' (KOE-674): an
  // official type would take away the own classes the entries are in, which the save refuses.
  const classDaysEntered = enteredClassCodes(event.classes).length > 0 || !!enteredClasses?.length
  const typeLocked = hasEntries || classDaysEntered
  const ownClassesEntered = typeLocked && !!event.ownClasses?.length
  // The event's days are day keys (KOE-1547), counted and moved as days whatever zone the browser is in.
  const eventStartDay = event.startDate
  const eventEndDay = event.endDate
  const handleDateChange = useCallback(
    (start: DayValue, end: DayValue) => {
      // A cleared field keeps the day the event has.
      const startDate = start ?? eventStartDay
      let endDate = end ?? eventEndDay

      let { entryEndDate, entryStartDate } = event

      if (startDate !== eventStartDay) {
        if (endDate === eventEndDay) {
          // startDate changed and endDate remained the same => keep the distance between the days
          endDate = addDays(startDate, daysBetween(eventStartDay, eventEndDay))
        }
        if (isDetaultEntryStartDate(entryStartDate, eventStartDay)) {
          entryStartDate = defaultEntryStartDate(startDate)
        }
        if (isDetaultEntryEndDate(entryEndDate, eventStartDay)) {
          entryEndDate = defaultEntryEndDate(startDate)
        }
      }
      onChange?.({
        classes: applySingleDayNowtGroups(
          formatTypeOf(event),
          startDate,
          endDate,
          // An own class the shorter trial left without a day gets the one day there is: a trial of one day
          // offers no choice of it (KOE-1768).
          withTrialDays(updateClassDates(event, startDate, endDate), event.ownClasses, { endDate, startDate })
        ),
        endDate,
        entryEndDate,
        entryStartDate,
        startDate,
      })
    },
    [event, eventEndDay, eventStartDay, onChange]
  )
  // The event as the form opened: an official trial that asked for the team then may still have the question
  // taken off, and put back before the save (KOE-1761).
  const [opened] = useState(event)
  const asksTeam = !!event.teamCompetition?.askAtEntry
  const handleTypeChange = useCallback(
    ({ eventType }: Partial<DogEvent>) => {
      // Only a NOWT can be a Mock trial (KOE-308); a trial that changes format drops the mark.
      const mockTrial = hasMockTrialChoice(eventType) ? event.mockTrial : null
      const filterClasses = getTypeClasses(eventType, eventTypeClasses, !!mockTrial)
      const official = OFFICIAL_EVENT_TYPES.includes(eventType ?? '')
      // An unofficial trial keeps its own classes (KOE-674); an official type runs none, so the list
      // goes with their days, as any class the new type does not run goes.
      const dropsOwnClasses = official && !!event.ownClasses?.length
      const classes = dropsOwnClasses ? [] : keptClasses(event, filterClasses)
      const judges =
        official && (event.judges.length === 0 || !event.judges[0].official)
          ? [{ id: 0, name: '', official: true }, ...event.judges]
          : event.judges
      const retrieveType = retrieveTypeOfNewType(
        event,
        eventType,
        !!eventType && !!officialEventTypes?.includes(eventType)
      )
      // Another type is another trial: the official type it follows is chosen anew (KOE-1718).
      onChange?.({
        classes,
        eventType,
        judges,
        mockTrial,
        officialFormat: null,
        retrieveType,
        ...(dropsOwnClasses ? { ownClasses: null } : {}),
        // The exercises' own scoring is a trial's that follows NOWT, and the format is chosen anew (KOE-1736).
        ...(event.exerciseScoring ? { exerciseScoring: null } : {}),
        // An official trial does not ask for the team at entry (KOE-1761).
        ...(asksTeam && !mayAskTeam({ eventType }, opened) ? teamQuestionPatch(event.teamCompetition, false) : {}),
      })
    },
    [asksTeam, event, eventTypeClasses, officialEventTypes, onChange, opened]
  )
  // An unofficial trial may follow an official type (KOE-1718), and then runs by its format. Any
  // unofficial trial may also run classes of its own (KOE-674), whatever format it follows. Its classes
  // follow the format; an entry keeps the class it was made in, so the choice cannot add or take away the
  // classes once there are entries (`isClassShapeChange`), and a result or a turn locks it altogether.
  const followsOfficialFormat = !!event.eventType && !isOfficialEventType(event.eventType, selectedEventType?.official)
  const changesShape = useCallback(
    (officialFormat: DogEvent['officialFormat']) =>
      hasEntries && isClassShapeChange(event, { ...event, officialFormat }),
    [hasEntries, event]
  )
  const handleOfficialFormatChange = useCallback(
    ({ officialFormat }: Partial<DogEvent>) => {
      // Clearing it is the one change the options cannot grey out; refused alike, as the helper text says.
      if (changesShape(officialFormat)) return
      const followedFormat = formatTypeOf({ eventType: event.eventType, officialFormat })
      const filterClasses = getTypeClasses(followedFormat, eventTypeClasses, event.mockTrial)
      const classes = applySingleDayNowtGroups(
        followedFormat,
        event.startDate,
        event.endDate,
        keptClasses(event, filterClasses)
      )
      // The exercises' own scoring goes with a format that is no longer NOWT (KOE-1736).
      const dropsScoring =
        !!event.exerciseScoring && !hasOwnExerciseScoring({ eventType: event.eventType, officialFormat })
      // A cleared choice is sent as null, which removes it from the stored event.
      onChange?.({
        classes,
        officialFormat: officialFormat ?? null,
        ...(dropsScoring ? { exerciseScoring: null } : {}),
      })
    },
    [changesShape, event, eventTypeClasses, onChange]
  )
  const officialFormatHelperText = officialFormatGuidance(officialFormatLocked, hasEntries, t)
  // Shown where the question is on too: a type marked official in the type table alone keeps it (`mayAskTeam`).
  const showsTeamCompetition = asksTeam || (!!event.eventType && mayAskTeam(event, opened, selectedEventType?.official))
  const handleTeamCompetitionChange = useCallback(
    (_e: ChangeEvent<HTMLInputElement>, checked: boolean) =>
      onChange?.(teamQuestionPatch(event.teamCompetition, checked)),
    [event.teamCompetition, onChange]
  )
  const handleMockTrialChange = useCallback(
    (_e: ChangeEvent<HTMLInputElement>, checked: boolean) => {
      // A Mock trial runs AVO and VOI only (KOE-308): marking the trial one drops its ALO classes.
      const classes = checked
        ? event.classes.filter((c) => isRegistrationClass(c.class) && isMockTrialClass(c.class))
        : event.classes
      onChange?.({ classes, mockTrial: checked })
    },
    [event.classes, onChange]
  )
  const [name, setName] = useLocalState(event.name ?? '', (value) => onChange?.({ name: value }))
  const handleNameChange = useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), [setName])
  // KOE-1263: the name can also be given in the other app languages; `name` stays the Finnish one.
  const [names, setNames] = useLocalState(event.names ?? EMPTY_TRANSLATIONS, (value) => onChange?.({ names: value }))
  const handleTranslatedNameChange = useCallback(
    (language: Language, value: string) => setNames((prev) => ({ ...prev, [language]: value })),
    [setNames]
  )
  const isEqualId = useCallback(
    (option?: { id?: number | string }, value?: string | { id?: number | string }) =>
      typeof value !== 'string' && option?.id === value?.id,
    []
  )
  const getId = useCallback((o?: string | { id?: number | string }) => (typeof o === 'string' ? o : (o?.id ?? '')), [])
  const getName = useCallback((o?: string | { name?: string }) => (typeof o === 'string' ? o : (o?.name ?? '')), [])
  const getNameOrEmail = useCallback(
    (o?: string | Partial<Person>) => (typeof o === 'string' ? o : o?.name || o?.email || ''),
    []
  )

  return (
    <CollapsibleSection
      title={t('eventInfo')}
      open={open}
      onOpenChange={onOpenChange}
      error={error}
      helperText={helperText}
    >
      <Grid
        container
        spacing={1}
        sx={{
          maxWidth: 1280,
        }}
      >
        <Grid container spacing={1}>
          <Grid sx={{ width: 600 }}>
            <DateRange
              startLabel={t('event.startDate')}
              endLabel={t('event.endDate')}
              start={eventStartDay}
              startDisabled={hasEntries || disabled}
              startError={errorStates?.startDate}
              startHelperText={helperTexts?.startDate}
              end={eventEndDay}
              endDisabled={disabled}
              endError={errorStates?.endDate}
              endHelperText={helperTexts?.endDate}
              required
              onChange={handleDateChange}
            />
          </Grid>
        </Grid>
        <Grid container spacing={1}>
          <Grid sx={{ width: 300 }}>
            <EventProperty
              id="eventType"
              disabled={typeLocked || disabled}
              helperText={ownClassesEntered ? t('event.ownClasses.entered') : undefined}
              event={event}
              fields={fields}
              options={eventTypes ?? []}
              onChange={handleTypeChange}
            />
          </Grid>
        </Grid>
        {followsOfficialFormat ? (
          <Grid container spacing={1}>
            <Grid sx={{ width: 600 }}>
              <EventProperty
                disabled={disabled || officialFormatLocked}
                event={event}
                fields={fields}
                getOptionDisabled={changesShape}
                helperText={officialFormatHelperText}
                id="officialFormat"
                onChange={handleOfficialFormatChange}
                options={OFFICIAL_FORMATS}
              />
            </Grid>
          </Grid>
        ) : null}
        {showsTeamCompetition ? (
          <Grid container spacing={1}>
            <Grid sx={{ width: 600 }}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={asksTeam}
                    disabled={disabled}
                    name="teamCompetition"
                    onChange={handleTeamCompetitionChange}
                  />
                }
                label={t('event.teamCompetition')}
              />
            </Grid>
          </Grid>
        ) : null}
        {hasMockTrialChoice(event.eventType) ? (
          <Grid container spacing={1}>
            <Grid sx={{ width: 600 }}>
              <FormControlLabel
                control={
                  <Checkbox
                    checked={!!event.mockTrial}
                    disabled={hasEntries || disabled}
                    name="mockTrial"
                    onChange={handleMockTrialChange}
                  />
                }
                label={t('event.mockTrial')}
              />
            </Grid>
          </Grid>
        ) : null}
        <RetrieveTypeChoice
          disabled={disabled}
          error={errorStates?.retrieveType}
          eventType={event.eventType}
          helperText={helperTexts?.retrieveType}
          official={selectedEventType?.official}
          onChange={onChange}
          required={fields?.required.retrieveType}
          retrieveType={event.retrieveType}
        />
        <Grid container spacing={1}>
          <Grid sx={{ width: 600 }}>
            <TextField
              disabled={disabled}
              label={`${t('event.name')} (${t('locale.fi')})`}
              fullWidth
              value={name}
              onChange={handleNameChange}
            />
          </Grid>
          {EVENT_TRANSLATION_LANGUAGES.map((language) => {
            const languageName = t(`locale.${language}`)
            return (
              <Grid key={language} sx={{ width: 600 }}>
                <TextField
                  disabled={disabled}
                  label={`${t('event.name')} (${languageName})`}
                  fullWidth
                  value={names[language] ?? ''}
                  onChange={(e) => handleTranslatedNameChange(language, e.target.value)}
                />
              </Grid>
            )
          })}
        </Grid>
        <Grid container spacing={1}>
          <Grid sx={{ width: 600 }}>
            <EventProperty
              disabled={disabled}
              event={event}
              fields={fields}
              getOptionKey={getId}
              getOptionLabel={getName}
              id="organizer"
              isOptionEqualToValue={isEqualId}
              mapValue={(v: Organizer) => (v ? { id: v.id, name: v.name } : v)}
              onChange={onChange}
              options={organizers ?? []}
              renderOption={(props, option) => {
                if (!option) return null
                return (
                  <li {...props} key={option.id}>
                    {option.name}
                  </li>
                )
              }}
            />
          </Grid>
          <Grid sx={{ width: 300 }}>
            <EventProperty
              disabled={disabled}
              event={event}
              fields={fields}
              freeSolo
              id="location"
              onChange={onChange}
              options={locations ?? []}
            />
          </Grid>
        </Grid>
        <Grid container spacing={1}>
          <Grid sx={{ width: 450 }}>
            <EventProperty
              disabled={disabled}
              event={event}
              fields={fields}
              getOptionKey={getId}
              getOptionLabel={getNameOrEmail}
              id="official"
              isOptionEqualToValue={isEqualId}
              onChange={onChange}
              options={availableOfficials}
            />
          </Grid>
          <Grid sx={{ width: 450 }}>
            <EventProperty
              disabled={disabled}
              event={event}
              fields={fields}
              getOptionKey={getId}
              getOptionLabel={getNameOrEmail}
              // The members of the organizer are offered once it is chosen; until then the list holds
              // the officials only, and a name missing from it looks like a bug (KOE-1473).
              helperText={secretaryGuidance}
              id="secretary"
              isOptionEqualToValue={isEqualId}
              noOptionsText={secretaryGuidance}
              onChange={onChange}
              options={secretaries ?? []}
            />
          </Grid>
        </Grid>
      </Grid>
    </CollapsibleSection>
  )
}

export default memo(BasicInfoSection)

/**
 * The game-or-dummies choice after a change of type (KOE-439). A B-trial starts with game (KOE-1570). That
 * may be only the default, so an unofficial event that was a B-trial says nothing until it is chosen;
 * between unofficial types the choice stays (KOE-1505). The other official types have none.
 */
function retrieveTypeOfNewType(
  event: Pick<BasicInfoEvent, 'eventType' | 'retrieveType'>,
  eventType: string | undefined,
  official: boolean
): RetrieveType | null {
  if (requiresRetrieveType(eventType)) return event.retrieveType ?? 'game'
  if (requiresRetrieveType(event.eventType) || !hasRetrieveTypeChoice(eventType, official)) return null
  return event.retrieveType ?? null
}

/**
 * The class days a trial keeps when its type or the format it follows changes: the days of its own
 * classes while it has any (KOE-674), else the days of the official classes `typeClasses` runs.
 */
function keptClasses(event: Pick<BasicInfoEvent, 'classes' | 'ownClasses'>, typeClasses: readonly RegistrationClass[]) {
  if (event.ownClasses?.length) {
    const own = ownClassCodes(event)
    return event.classes.filter((c) => own.includes(c.class))
  }
  return event.classes.filter((c) => isRegistrationClass(c.class) && typeClasses.includes(c.class))
}

/**
 * The change that has the entry form ask for the team or not (KOE-1761), the other settings of the
 * competition kept: the form merges it into them, so the question goes as a null.
 */
function teamQuestionPatch(
  teamCompetition: BasicInfoEvent['teamCompetition'],
  asks: boolean
): Pick<Patch<DogEvent>, 'teamCompetition'> {
  if (asks) return { teamCompetition: { askAtEntry: true } }
  return { teamCompetition: withoutTeamQuestion(teamCompetition ?? {}) ? { askAtEntry: null } : null }
}

/** What the official type choice says under it: why it is locked, or which types it still offers. */
function officialFormatGuidance(locked: boolean, hasEntries: boolean, t: TFunction): string | undefined {
  if (locked) return t('event.officialFormatLocked')
  if (hasEntries) return t('event.officialFormatClassShape')
  return undefined
}

/** The classes moved along with the start, each the same number of days from it; a class past the end is dropped. */
function updateClassDates(event: PartialEvent, startDay: DayKey, endDay: DayKey) {
  const result: EventClass[] = []
  for (const c of event.classes) {
    const day = addDays(startDay, daysBetween(event.startDate, c.date ?? event.startDate))
    if (day <= endDay) {
      result.push({ ...c, date: day })
    }
  }
  return result
}
