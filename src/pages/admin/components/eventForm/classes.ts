import type { RegistrationClass } from '@/types'
import { isMockTrialClass, OFFICIAL_EVENT_TYPES } from '@/lib/event'

/** The official classes a trial of the type may run; a Mock trial runs AVO and VOI only (KOE-308). */
export const getTypeClasses = (
  eventType?: string,
  eventTypeClasses?: Readonly<Record<string, readonly RegistrationClass[]>>,
  mockTrial?: boolean
) => {
  const classes = OFFICIAL_EVENT_TYPES.includes(eventType ?? '')
    ? (eventTypeClasses?.[eventType ?? ''] ?? [])
    : (eventTypeClasses?.unofficialEvents ?? [])
  return mockTrial ? classes.filter(isMockTrialClass) : classes
}
