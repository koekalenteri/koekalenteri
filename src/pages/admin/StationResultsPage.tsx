import type { EventResultSubmission } from '../../api/registration'
import type { EventResultVersion, EventStation, StationTurnOp } from '../../types'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useAtomValue } from 'jotai'
import { enqueueSnackbar } from 'notistack'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import { getStationLink } from '../../api/station'
import { useEventSubscription } from '../../hooks/useEventSubscription'
import { reportError } from '../../lib/client/error'
import { isStoredEventResult } from '../../lib/client/resultConflict'
import { formatTypeOf } from '../../lib/event'
import { liveFormat, resolveStation } from '../../lib/liveFormat'
import { isScorableRegistration } from '../../lib/registration'
import { stationDogsInOrder } from '../../lib/results'
import { Path } from '../../routeConfig'
import { StationScoring } from '../components/stationScoring/StationScoring'
import { idTokenAtom } from '../state'
import { EntryPageHeader } from './components/EntryPageHeader'
import EventNotFound from './components/EventNotFound'
import { StationPhasesEditor } from './eventResultsPage/StationPhasesEditor'
import { useIsOfficialEventType } from './hooks/useIsOfficialEventType'
import { useResultsLock } from './hooks/useResultsLock'
import { adminConfirmedEventAtom, adminEventRegistrationsAtom, useAdminEventActions } from './state'
import { useAdminEventScope } from './state/eventScope'
import { useKennelliittoResults, useSaveEventResults, useStoreEventResults } from './state/registrations/actions'

/**
 * The event secretary's view of one post: `StationScoring` over the admin data, plus the controls for
 * the live entry link a judge's secretary without an account scores through (KOE-1258).
 */
export default function StationResultsPage() {
  const { t } = useTranslation()
  const { id: eventId = '', stationId = '' } = useParams()
  useAdminEventScope(eventId)
  const token = useAtomValue(idTokenAtom)
  const event = useAtomValue(adminConfirmedEventAtom(eventId))
  const registrations = useAtomValue(adminEventRegistrationsAtom(eventId))
  const eventActions = useAdminEventActions()
  const saveResults = useSaveEventResults(eventId)
  const storeResults = useStoreEventResults(eventId)
  const kc = useKennelliittoResults(eventId)
  // The other posts' scores, the token link's saves and its turns arrive over the socket only while
  // this page is subscribed to the event.
  useEventSubscription(eventId)

  // The state Kennelliitto reports is what locks, so an official trial's post reads it when it opens: a trial
  // handed over or confirmed in Omakoira directly locks here (KOE-1222), and one the judge sent back opens.
  const official = useIsOfficialEventType(event?.eventType)
  const { locked, refreshState } = useResultsLock(event, kc.preview, { readOnOpen: official })
  // A save found the trial locked, or a dog it named gone: the page learns it the same way the results page does.
  // The read covers the dogs only; a changed running order is on the event, which arrives over the socket.
  const handleLocked = useCallback(() => {
    refreshState().catch(reportError)
  }, [refreshState])
  const handleRefused = useCallback(() => {
    kc.reload().catch(reportError)
  }, [kc])

  // The event's own post, or the implicit single post of a format that lays none out (NOME-B, NOU).
  const station = event && resolveStation(event, stationId)
  // The dogs as the post's link lists them: in the order their groups come here, each with its tasks here.
  const scorable = useMemo(
    () => (event ? stationDogsInOrder(event, stationId, registrations.filter(isScorableRegistration)) : []),
    [event, registrations, stationId]
  )

  // What came back is the stored truth for that dog: folding it in is what marks the dog as done in
  // the queue, and what keeps the post from scoring it twice.
  const handleSave = useCallback(async (submission: EventResultSubmission) => saveResults([submission]), [saveResults])

  // The secretary left the other writer's version standing: the conflict's whole round is now this dog's row.
  const handleStored = useCallback(
    (stored: { id: string; eventResult: EventResultVersion }) => {
      storeResults([stored].filter(isStoredEventResult), { unlessLater: true }).catch(reportError)
    },
    [storeResults]
  )

  // The answer is the freshest timeline there is, and the action writes it onto the event atom;
  // the socket's own copy of the same change arrives later and changes nothing.
  const handleTurn = useCallback(
    async (op: StationTurnOp) => {
      await eventActions.recordStationTurn(eventId, { ...op, stationId })
    },
    [eventActions, eventId, stationId]
  )

  const handleCopyLink = useCallback(async () => {
    const { token: linkToken } = await getStationLink(eventId, stationId, token ?? '')
    await navigator.clipboard.writeText(`${globalThis.location.origin}${Path.liveEntry(eventId, stationId, linkToken)}`)
    enqueueSnackbar(t('results.liveEntryLinkCopied'), { variant: 'success' })
  }, [eventId, stationId, t, token])

  // A change to the post is written onto the event. An implicit post has not been written anywhere
  // until now, so the first change is what puts it there.
  const saveStation = useCallback(
    async (changes: Partial<EventStation>) => {
      if (!event || !station) return
      const changed = { ...station, ...changes }
      const stations = event.stations?.some((item) => item.id === station.id)
        ? event.stations.map((item) => (item.id === station.id ? changed : item))
        : [...(event.stations ?? []), changed]
      await eventActions.save({ ...event, stations })
    },
    [event, eventActions, station]
  )

  // Bumping the version invalidates every link handed out; the next copy serves a fresh one.
  const handleRevokeLink = useCallback(async () => {
    if (!station) return
    await saveStation({ tokenVersion: (station.tokenVersion ?? 1) + 1 })
    enqueueSnackbar(t('results.liveEntryLinkRevoked'), { variant: 'success' })
  }, [saveStation, station, t])

  if (!event?.id || !station) return <EventNotFound />

  // A format whose phases are the post's own gets them written here, at the post, on the day.
  const format = liveFormat(formatTypeOf(event))
  const ownPhases = format.tasks === 'phases' && !format.phases
  // Where the day runs at one post, "Suorituspaikka 1" names nothing anyone calls it.
  const title = format.posts === 'one' ? t('results.title') : `${t('event.station')} ${station.number}`

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, maxHeight: '100%', maxWidth: '100%' }}>
      <Stack
        direction="row"
        spacing={1}
        sx={{
          alignItems: 'center',
          flexWrap: 'wrap',
          justifyContent: 'flex-end',
          pb: 1,
        }}
      >
        {ownPhases && (
          <StationPhasesEditor onSave={(phases) => saveStation({ phases })} phases={station.phases ?? []} />
        )}
        <Box
          sx={{
            flexGrow: 1,
          }}
        />
        <Button onClick={handleRevokeLink} size="small">
          {t('results.revokeLiveEntryLink')}
        </Button>
        <Button onClick={handleCopyLink} size="small" variant="outlined">
          {t('results.copyLiveEntryLink')}
        </Button>
      </Stack>
      <StationScoring
        classes={event.classes}
        event={event}
        header={
          // The event secretary came from the results page and goes back there; the token link has no such page.
          <EntryPageHeader
            back={{ label: t('results.backToResults'), to: Path.admin.results(eventId) }}
            event={event}
            title={title}
          >
            {/* Only the link to Kennelliitto's trial is marked: the old kcId alone says nothing the results can use */}
            {event.kcGuid && (
              <Typography sx={{ color: 'text.secondary' }} variant="body2">
                {t('event.kcGuidLinked')}
              </Typography>
            )}
          </EntryPageHeader>
        }
        locked={locked}
        lockedText={t('results.kennelliitto.lockedPost')}
        onLocked={handleLocked}
        onRefused={handleRefused}
        onSave={handleSave}
        onStored={handleStored}
        onTurn={handleTurn}
        registrations={scorable}
        station={station}
        turns={event.turns ?? []}
      />
    </Box>
  )
}
