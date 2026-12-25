import type { Language } from '../../types'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useAtom, useAtomValue } from 'jotai'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { currentYear, TIME_ZONE } from '../../lib/day'
import { storedYear } from '../../lib/event'
import AutocompleteSingle from '../components/AutocompleteSingle'
import CancellationRateChart from '../components/stats/CancellationRateChart'
import CapacityUtilizationChart, { ALL_CLASSES_ID } from '../components/stats/CapacityUtilizationChart'
import DemandVsCapacityChart from '../components/stats/DemandVsCapacityChart'
import JudgeWorkloadTable from '../components/stats/JudgeWorkloadTable'
import MemberShareChart from '../components/stats/MemberShareChart'
import OrganizerFinanceChart from '../components/stats/OrganizerFinanceChart'
import OrganizerRegistrationsChart from '../components/stats/OrganizerRegistrationsChart'
import YearSelector from '../components/stats/YearSelector'
import {
  ALL_EVENT_TYPES_ID,
  adminActiveEventTypesAtom,
  adminCapacityStatsAtom,
  adminCapacityStatsEventTypeAtom,
  adminJudgeWorkloadAtom,
  adminOrganizerEventStatsAtom,
  adminStatsOrganizerIdAtom,
  adminStatsOrganizersAtom,
  adminStatsYearAtom,
} from './state'

export default function OrganizerStatsPage() {
  const { t, i18n } = useTranslation()
  const thisYear = currentYear(TIME_ZONE)
  const [pickedYear, setPickedYear] = useAtom(adminStatsYearAtom)
  const year = pickedYear ?? thisYear
  const [organizerId, setOrganizerId] = useAtom(adminStatsOrganizerIdAtom)
  const orgs = useAtomValue(adminStatsOrganizersAtom)
  const options = useMemo(() => [{ id: '', name: t('all') }, ...orgs], [orgs, t])

  useEffect(() => {
    if (orgs.length === 1) {
      setOrganizerId(orgs[0].id)
    } else if (!orgs.some((org) => org.id === organizerId)) {
      setOrganizerId('')
    }
  }, [orgs, organizerId, setOrganizerId])

  const allOrganizerStats = useAtomValue(adminOrganizerEventStatsAtom)
  const judgeWorkload = useAtomValue(adminJudgeWorkloadAtom(`${year}|${organizerId}`))

  // Derived from the stats already loaded rather than from /stats: the global year list would
  // cost four queries per year, and years with no events of your own are not selectable anyway.
  const years = useMemo(() => {
    // A row without a calendar day (no date, or the year 1) has no year to offer.
    const found = new Set(
      allOrganizerStats.flatMap((item) => {
        const itemYear = storedYear(item.date)
        return itemYear === undefined ? [] : [itemYear]
      })
    )
    found.add(thisYear)
    return [...found].sort((a, b) => a - b)
  }, [allOrganizerStats, thisYear])

  // Fetched once, unfiltered — the year/organizer pickers just filter this in memory.
  const organizerStats = useMemo(
    () =>
      allOrganizerStats.filter((item) => {
        if (organizerId && item.organizerId !== organizerId) return false
        return storedYear(item.date) === year
      }),
    [allOrganizerStats, organizerId, year]
  )

  const eventTypes = useAtomValue(adminActiveEventTypesAtom)
  const eventTypeOptions = useMemo(
    () => [
      { id: ALL_EVENT_TYPES_ID, name: t('all') },
      ...eventTypes.map((et) => ({ id: et.eventType, name: et.description[i18n.language as Language] })),
    ],
    [eventTypes, i18n.language, t]
  )
  const [capacityEventType, setCapacityEventType] = useAtom(adminCapacityStatsEventTypeAtom)
  const capacityStats = useAtomValue(adminCapacityStatsAtom(`${capacityEventType}|${organizerId}`))

  const capacityClasses = useMemo(
    () => [...new Set(capacityStats.map((entry) => entry.class))].sort((a, b) => a.localeCompare(b)),
    [capacityStats]
  )
  // Falls back to the first available class whenever the explicit pick isn't (or is no longer) valid.
  const [selectedCapacityClass, setSelectedCapacityClass] = useState<string>()
  const capacityClass =
    selectedCapacityClass &&
    (selectedCapacityClass === ALL_CLASSES_ID || capacityClasses.includes(selectedCapacityClass))
      ? selectedCapacityClass
      : (capacityClasses[0] ?? '')
  const capacityClassOptions = useMemo(
    () => [{ id: ALL_CLASSES_ID, name: t('all') }, ...capacityClasses.map((c) => ({ id: c, name: c }))],
    [capacityClasses, t]
  )

  // The pickers scroll out of sight above the charts, so every title repeats what its chart is
  // drawn for. A picker left at "all" narrows nothing and is left out; the event type and class
  // go in by their codes (NOME-B, ALO), which is how they are spoken of and short enough to fit.
  const organizerFilters = useMemo(() => {
    const name = orgs.find((org) => org.id === organizerId)?.name
    return name ? [name] : []
  }, [organizerId, orgs])
  const yearFilters = useMemo(() => [...organizerFilters, `${year}`], [organizerFilters, year])
  const capacityFilters = useMemo(
    () => [
      ...organizerFilters,
      ...(capacityEventType !== ALL_EVENT_TYPES_ID ? [capacityEventType] : []),
      ...(capacityClass && capacityClass !== ALL_CLASSES_ID ? [capacityClass] : []),
    ],
    [capacityClass, capacityEventType, organizerFilters]
  )

  return (
    <Stack spacing={4} sx={{ p: 1, width: '100%' }}>
      <Typography variant="h1">{t('stats.admin.overviewTitle')}</Typography>

      <AutocompleteSingle
        disabled={orgs.length < 2}
        size="small"
        options={options}
        label={t('organization')}
        getOptionLabel={(o) => o.name}
        value={options.find((o) => o.id === organizerId) ?? null}
        onChange={(o) => setOrganizerId(o?.id ?? '')}
        sx={{ maxWidth: 300 }}
      />

      <YearSelector years={years} value={year} onChange={setPickedYear} />

      <OrganizerFinanceChart items={organizerStats} filters={yearFilters} />

      <OrganizerRegistrationsChart items={organizerStats} filters={yearFilters} />

      <MemberShareChart items={organizerStats} filters={yearFilters} />

      <JudgeWorkloadTable data={judgeWorkload} filters={yearFilters} />

      <Stack direction="row" spacing={2}>
        <AutocompleteSingle
          size="small"
          options={eventTypeOptions}
          label={t('stats.admin.eventType')}
          getOptionLabel={(o) => o.name}
          value={eventTypeOptions.find((o) => o.id === capacityEventType) ?? null}
          onChange={(o) => setCapacityEventType(o?.id ?? '')}
          sx={{ maxWidth: 300 }}
        />
        <AutocompleteSingle
          disabled={capacityClassOptions.length < 2}
          size="small"
          options={capacityClassOptions}
          label={t('stats.admin.class')}
          getOptionLabel={(o) => o.name}
          value={capacityClassOptions.find((o) => o.id === capacityClass) ?? null}
          onChange={(o) => setSelectedCapacityClass(o?.id ?? '')}
          sx={{ maxWidth: 300 }}
        />
      </Stack>

      {capacityEventType && (
        <>
          <CapacityUtilizationChart data={capacityStats} classKey={capacityClass} filters={capacityFilters} />
          <DemandVsCapacityChart data={capacityStats} classKey={capacityClass} filters={capacityFilters} />
          <CancellationRateChart data={capacityStats} classKey={capacityClass} filters={capacityFilters} />
        </>
      )}
    </Stack>
  )
}
