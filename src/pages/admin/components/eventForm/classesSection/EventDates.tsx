import type { RegistrationClass } from '@/types'
import type { SectionProps, TrialClassesEvent } from '../types'
import Stack from '@mui/material/Stack'
import { useMemo } from 'react'
import { formatTypeOf, getUniqueEventClasses, OFFICIAL_EVENT_TYPES } from '@/lib/event'
import { ClassGroups } from './eventDates/ClassGroups'
import { EventGroups } from './eventDates/EventGroups'

interface Props extends Pick<SectionProps, 'disabled' | 'onChange'> {
  readonly event: TrialClassesEvent
  readonly eventTypeClasses?: readonly RegistrationClass[]
  readonly invalidClasses?: string[]
  readonly invalidClassesHelperText?: string
}

export const EventDates = ({
  disabled,
  event,
  eventTypeClasses,
  invalidClasses,
  invalidClassesHelperText,
  onChange,
}: Readonly<Props>) => {
  const classes = useMemo(() => getUniqueEventClasses(event), [event])
  // An official format fixes its classes; an unofficial trial following one runs that format's (KOE-1718).
  const isOfficial = useMemo(() => OFFICIAL_EVENT_TYPES.includes(formatTypeOf(event) ?? ''), [event])

  if (isOfficial ? eventTypeClasses?.length === 0 : event.classes.length === 0) {
    return <EventGroups disabled={disabled} event={event} onChange={onChange} />
  }

  return (
    <Stack
      sx={{
        gap: 1,
      }}
    >
      {classes.map((c) => (
        <ClassGroups
          key={c}
          disabled={disabled}
          error={invalidClasses?.includes(c)}
          event={event}
          eventClass={c}
          helperText={invalidClasses?.includes(c) ? invalidClassesHelperText : undefined}
          onChange={onChange}
        />
      ))}
    </Stack>
  )
}
