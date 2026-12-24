import type { ValidationResult } from '@/i18n/validation'
import type { DeepPartial, DogEvent, EventState, Patch } from '@/types'

export interface PartialEvent
  extends Omit<
    DeepPartial<DogEvent>,
    'startDate' | 'endDate' | 'classes' | 'judges' | 'official' | 'secretary' | 'dates' | 'kcId' | 'kcGuid'
  > {
  startDate: DogEvent['startDate']
  endDate: DogEvent['endDate']
  classes: DogEvent['classes']
  judges: DogEvent['judges']
  official?: Partial<DogEvent['official']>
  secretary?: Partial<DogEvent['secretary']>
  dates?: NonNullable<DogEvent['dates']>
  kcId?: NonNullable<DogEvent['kcId']> | null
  kcGuid?: NonNullable<DogEvent['kcGuid']> | null

  cost?: DogEvent['cost']
  costMember?: NonNullable<DogEvent['costMember']>
}

type RequiredFieldState = Partial<{
  [Property in keyof DogEvent]: EventState
}>

type RequiredFields = Partial<{
  [Property in keyof DogEvent]: boolean
}>

export type FieldRequirements = {
  state: RequiredFieldState
  required: RequiredFields
}
/**
 * A section's slice of the event as EventForm builds it: every field the section's type lists, each one
 * written out, so a field left out of the slice fails the typecheck rather than reading as empty in the
 * section (KOE-1440, KOE-1736).
 */
export type SectionSlice<T> = { [K in keyof Required<T>]: T[K] }

export type JudgesEvent = Pick<
  PartialEvent,
  'classes' | 'endDate' | 'eventType' | 'judges' | 'mockTrial' | 'officialFormat' | 'ownClasses' | 'startDate'
>

/** The trial's classes, official or its own, and what decides which it may run. */
export type TrialClassesEvent = Pick<
  PartialEvent,
  'classes' | 'endDate' | 'entries' | 'eventType' | 'mockTrial' | 'officialFormat' | 'ownClasses' | 'startDate'
>

export type BasicInfoEvent = Pick<
  PartialEvent,
  | 'classes'
  | 'contactInfo'
  | 'dates'
  | 'endDate'
  | 'entries'
  | 'entryEndDate'
  | 'entryStartDate'
  | 'eventType'
  | 'exerciseScoring'
  | 'id'
  | 'judges'
  | 'kcEvent'
  | 'kcGuid'
  | 'kcId'
  | 'location'
  | 'mockTrial'
  | 'name'
  | 'names'
  | 'official'
  | 'officialFormat'
  | 'organizer'
  | 'ownClasses'
  | 'placesPerDay'
  | 'retrieveType'
  | 'secretary'
  | 'startDate'
  | 'teamCompetition'
>

export type PaymentEvent = Pick<PartialEvent, 'cost' | 'costMember' | 'entryStartDate' | 'paymentTime'>

export type EntryEvent = Pick<
  PartialEvent,
  | 'classes'
  | 'createdAt'
  | 'dates'
  | 'endDate'
  | 'entryEndDate'
  | 'entryStartDate'
  | 'eventType'
  | 'officialFormat'
  | 'ownClasses'
  | 'places'
  | 'placesPerDay'
  | 'priority'
  | 'restrictions'
  | 'startDate'
>

export interface SectionProps {
  readonly event: PartialEvent
  readonly disabled?: boolean
  readonly changes?: Patch<DogEvent>
  readonly fields?: FieldRequirements
  readonly errorStates?: { [Property in keyof DogEvent]?: boolean }
  readonly helperTexts?: { [Property in keyof DogEvent]?: string }
  readonly errors?: ValidationResult<PartialEvent, 'event'>[]
  readonly open?: boolean
  readonly onChange?: (event: Patch<DogEvent>) => void
  readonly onOpenChange?: (value: boolean) => void
}

type EventCallback = (event: PartialEvent) => boolean
export type EventFlag = boolean | EventCallback
export type EventFlags = Partial<{
  [Property in keyof DogEvent]: EventFlag
}>
