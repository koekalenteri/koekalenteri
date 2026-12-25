import type { Registration } from '../../types'
import type { EventViewDialog } from './state/eventViewDialog'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import Modal from '@mui/material/Modal'
import Stack from '@mui/material/Stack'
import Tab from '@mui/material/Tab'
import Tabs from '@mui/material/Tabs'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router'
import useAdminEventRegistrationInfo from '../../hooks/useAdminEventRegistrationsInfo'
import { useEventSubscription } from '../../hooks/useEventSubscription'
import { reportError } from '../../lib/client/error'
import { formatTypeOf, hasEntryEnded, hasSharedReserveList, isEntryEditingClosed } from '../../lib/event'
import { isEventClass } from '../../lib/eventClass'
import { getRegistrationClass } from '../../lib/registration'
import CancelDialog from '../components/CancelDialog'
import LoadingIndicator from '../components/LoadingIndicator'
import { useHelpPath } from '../state/docs'
import EventNotFound from './components/EventNotFound'
import ClassEntrySelection from './eventViewPage/ClassEntrySelection'
import DuplicatePayments from './eventViewPage/DuplicatePayments'
import EventDetailsDialog from './eventViewPage/EventDetailsDialog'
import InfoPanel from './eventViewPage/InfoPanel'
import { PANEL_HANDLE_WIDTH } from './eventViewPage/infoPanel/styles'
import MessageRecipientsDialog from './eventViewPage/MessageRecipientsDialog'
import OtherViewers from './eventViewPage/OtherViewers'
import { RefundDailog } from './eventViewPage/RefundDialog'
import RegistrationCreateDialog from './eventViewPage/RegistrationCreateDialog'
import RegistrationEditDialog from './eventViewPage/RegistrationEditDialog'
import SendMessageDialog from './eventViewPage/SendMessageDialog'
import TabPanel from './eventViewPage/TabPanel'
import Title from './eventViewPage/Title'
import { useIsOfficialEventType } from './hooks/useIsOfficialEventType'
import { useResultsLock } from './hooks/useResultsLock'
import {
  adminBackgroundActionsRunningAtom,
  adminConfirmedEventAtom,
  adminDuplicatePaymentsRefreshAtom,
  adminEventClassAtom,
  adminEventIdAtom,
  adminEventViewDialogAtom,
  adminProjectedEventRegistrationsAtom,
  adminRegistrationIdAtom,
  useAdminEventActions,
} from './state'
import { useAdminEventScope } from './state/eventScope'
import { useAdminRegistrationActions, useKennelliittoResults } from './state/registrations/actions'

/** Tab id of the whole-trial list a shared reserve list gets; no class can carry this name. */
const ALL_CLASSES_TAB = '*'

export default function EventViewPage() {
  const { t } = useTranslation()
  // The open dialog is one value the whole page shares: the actions that open one sit in the entry
  // lists, the info panel and the entry's own dialog, and set it from there (KOE-1347, KOE-1493).
  const [dialog, setDialog] = useAtom(adminEventViewDialogAtom)
  const closeDialog = useCallback(() => setDialog(undefined), [setDialog])
  // The message dialog keeps its recipients through its closing fade.
  const [message, setMessage] = useState<Extract<EventViewDialog, { kind: 'message' }>>()
  useEffect(() => {
    if (dialog?.kind === 'message') setMessage(dialog)
  }, [dialog])
  // Leaving the page closes whatever was open; the next event must not start with a dialog up.
  useEffect(() => closeDialog, [closeDialog])

  const params = useParams()
  const eventId = params.id ?? ''
  useAdminEventScope(eventId)
  const { viewers } = useEventSubscription(eventId)
  const [, setSelectedEventId] = useAtom(adminEventIdAtom)
  const event = useAtomValue(adminConfirmedEventAtom(eventId))
  // The secretary's guide is one page while entry is open and another once it has ended (KOE-1402).
  useHelpPath(event && hasEntryEnded(event) ? 'secretary/after-entry-closes' : 'secretary/while-entry-is-open')
  const actions = useAdminRegistrationActions(eventId)
  const eventActions = useAdminEventActions()
  // The step indicator shows a trial handed to the chief judge whether the panel is open or not, so the
  // page reads Kennelliitto's state once the trial shows locked: a trial the judge sent back opens again
  // here, and in the panel's Omakoira section, without anyone asking (KOE-1579).
  const official = useIsOfficialEventType(event?.eventType)
  const kc = useKennelliittoResults(eventId)
  const { refreshState: refreshResultsState } = useResultsLock(official ? event : undefined, kc.preview)

  const [selectedEventClass, setSelectedEventClass] = useAtom(adminEventClassAtom)
  const [selectedRegistrationId, setSelectedRegistrationId] = useAtom(adminRegistrationIdAtom)
  const allRegistrations = useAtomValue(adminProjectedEventRegistrationsAtom(eventId))
  const selectedRegistration = useMemo(
    () => selectedRegistrationId && allRegistrations.find((r) => r.id === selectedRegistrationId),
    [allRegistrations, selectedRegistrationId]
  )
  const { eventClasses, stateByClass, missingClasses } = useAdminEventRegistrationInfo(event, allRegistrations)
  // The entry stays readable after its class has been judged, but not editable; the class the entry
  // sits in decides, the same way the list's own actions are gated (KOE-1388). What was typed of a
  // dog entered by hand stays the secretary's to fix for the results send, the number too until
  // Kennelliitto may hold a result for it (KOE-1650, KOE-1674).
  const entryEditingClosed = useMemo(() => {
    if (!event) return false
    const registrationClass = selectedRegistration ? getRegistrationClass(selectedRegistration, event) : undefined
    return isEntryEditingClosed(event, registrationClass ? stateByClass[registrationClass] : event.state)
  }, [event, selectedRegistration, stateByClass])
  const allClasses = useMemo(() => eventClasses.concat(missingClasses), [eventClasses, missingClasses])
  const currentEventClass = useMemo(
    () => (selectedEventClass && allClasses.includes(selectedEventClass) ? selectedEventClass : allClasses[0]),
    [allClasses, selectedEventClass]
  )
  const backgroundActionsRunning = useAtomValue(adminBackgroundActionsRunningAtom)

  // A WT trial's reserve list is the whole trial's, so it gets a tab of its own that spans every
  // class: one list to pick from, and a dropped dog lands in the class it entered (KOE-912).
  const [allClassesTabSelected, setAllClassesTabSelected] = useState(false)
  const tabs = useMemo(
    () => (event && hasSharedReserveList(formatTypeOf(event)) ? [...allClasses, ALL_CLASSES_TAB] : allClasses),
    [allClasses, event]
  )
  const allClassesTabIndex = tabs.indexOf(ALL_CLASSES_TAB)
  const activeTab = useMemo(
    () =>
      allClassesTabSelected && allClassesTabIndex >= 0
        ? allClassesTabIndex
        : Math.max(tabs.indexOf(currentEventClass), 0),
    [allClassesTabIndex, allClassesTabSelected, currentEventClass, tabs]
  )

  const handleTabChange = useCallback(
    (_: React.SyntheticEvent, newValue: number) => {
      const next = tabs[newValue]
      setAllClassesTabSelected(next === ALL_CLASSES_TAB)
      if (isEventClass(event ?? {}, next)) {
        setSelectedEventClass(next)
      }
    },
    [event, setSelectedEventClass, tabs]
  )

  // The secretary picks the recipient groups first, and writes the message to them after (KOE-1073).
  const handleRecipientsContinue = useCallback(
    (recipients: Registration[]) => setDialog({ kind: 'message', recipients, templateId: 'message' }),
    [setDialog]
  )

  const handleCancel = useCallback(
    async (reason: string) => {
      if (!selectedRegistration) return
      closeDialog()
      await actions.cancel(selectedRegistration.eventId, selectedRegistration.id, reason)
    },
    [actions, closeDialog, selectedRegistration]
  )

  useEffect(() => {
    if (eventId) {
      setSelectedEventId(eventId)
    }
  }, [eventId, setSelectedEventId])

  const refreshDuplicatePayments = useSetAtom(adminDuplicatePaymentsRefreshAtom(eventId))

  useEffect(() => {
    const refresh = () => void actions.refreshIfStale().catch(reportError)

    refresh()

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') {
        refresh()
        refreshDuplicatePayments((count) => count + 1)
      }
    }
    document.addEventListener('visibilitychange', refreshWhenVisible)

    return () => document.removeEventListener('visibilitychange', refreshWhenVisible)
  }, [actions.refreshIfStale, refreshDuplicatePayments])

  useEffect(() => {
    if (!allClasses.length) {
      return
    }

    if (currentEventClass !== selectedEventClass && isEventClass(event ?? {}, currentEventClass)) {
      setSelectedEventClass(currentEventClass)
      setSelectedRegistrationId(undefined)
    } else if (!selectedEventClass || !allClasses.includes(selectedEventClass)) {
      const fallback = allClasses[0]
      if (isEventClass(event ?? {}, fallback)) {
        setSelectedEventClass(fallback)
      }
    }
  }, [allClasses, currentEventClass, event, selectedEventClass, setSelectedEventClass, setSelectedRegistrationId])

  if (!event?.id) {
    return <EventNotFound />
  }

  return (
    // The entry lists are laid out for a desk, and go wide before they go narrow (KOE-735).
    <Box sx={{ display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 900 }}>
      <OtherViewers viewers={viewers} />

      {/* The closed panel's handle stays over the page's right edge; the heading and the step strip end
          short of it, or its last step goes under the handle (KOE-1579). */}
      <Box sx={{ pr: `${PANEL_HANDLE_WIDTH + 8}px` }}>
        <Title event={event} />
      </Box>
      <InfoPanel
        event={event}
        onSetResultsPublished={(eventClass, date, published) =>
          eventActions.setResultsPublished(event, eventClass, date, published)
        }
        onSetStartNumbersPublished={(eventClass, published, date, time) =>
          eventClass
            ? eventActions.setStartNumbersClassPublished(event, eventClass, published, date, time)
            : eventActions.setStartNumbersPublished(event, published, date, time)
        }
        onSetStartListPublished={(eventClass, published) =>
          eventClass
            ? eventActions.setStartListClassPublished(event, eventClass, published)
            : eventActions.setStartListPublished(event, published)
        }
        onRefreshResultsState={refreshResultsState}
        registrations={allRegistrations}
      />

      {/* A boundary of its own: the entry lists do not wait for what stands beside them. */}
      <Suspense fallback={null}>
        <DuplicatePayments event={event} />
      </Suspense>
      <Stack
        direction="row"
        sx={{
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <Tabs value={activeTab} onChange={handleTabChange}>
          {tabs.map((eventClass) => (
            <Tab
              key={`tab-${eventClass}`}
              id={`tab-${eventClass}`}
              sx={{
                bgcolor: missingClasses.includes(eventClass) ? '#fdeded' : undefined,
                borderLeft: '1px solid',
                borderLeftColor: 'divider',
              }}
              label={eventClass === ALL_CLASSES_TAB ? t('eventManagement.allClasses') : eventClass}
            ></Tab>
          ))}
        </Tabs>
        <CircularProgress
          aria-label={t('loading')}
          size={20}
          color="info"
          sx={{ opacity: backgroundActionsRunning ? 1 : 0, transition: 'opacity 0.1s ease-in-out' }}
        />
      </Stack>

      {tabs.map((eventClass, index) => {
        const allClassesTab = eventClass === ALL_CLASSES_TAB

        return (
          <TabPanel key={`tabPanel-${eventClass}`} index={index} activeTab={activeTab}>
            {missingClasses.includes(eventClass) ? (
              <Alert severity="info" sx={{ m: 1 }}>
                {t('eventManagement.missingClass')}
              </Alert>
            ) : null}
            <ClassEntrySelection
              event={event}
              eventClass={allClassesTab ? undefined : eventClass}
              registrations={
                allClassesTab
                  ? allRegistrations
                  : allRegistrations.filter((registration) => getRegistrationClass(registration, event) === eventClass)
              }
              selectedRegistrationId={selectedRegistrationId}
              setSelectedRegistrationId={setSelectedRegistrationId}
              state={allClassesTab ? event.state : stateByClass[eventClass]}
            />
          </TabPanel>
        )
      })}
      <Suspense
        fallback={
          <Modal open>
            <Box tabIndex={-1}>
              <LoadingIndicator />
            </Box>
          </Modal>
        }
      >
        <RegistrationEditDialog
          event={event}
          onClose={closeDialog}
          open={dialog?.kind === 'edit'}
          registrationId={dialog?.kind === 'edit' ? (selectedRegistrationId ?? '') : ''}
          typedDogOnly={entryEditingClosed}
        />
        <RegistrationCreateDialog
          event={event}
          eventClass={
            isEventClass(event, selectedEventClass) && eventClasses.includes(selectedEventClass)
              ? selectedEventClass
              : undefined
          }
          onClose={closeDialog}
          open={dialog?.kind === 'create'}
        />
        <SendMessageDialog
          event={event}
          onClose={closeDialog}
          open={dialog?.kind === 'message'}
          registrations={message?.recipients ?? []}
          templateId={message?.templateId}
        />
        <MessageRecipientsDialog
          event={event}
          onCancel={closeDialog}
          onContinue={handleRecipientsContinue}
          open={dialog?.kind === 'recipients'}
          registrations={allRegistrations}
        />
        <EventDetailsDialog eventId={eventId} open={dialog?.kind === 'details'} onClose={closeDialog} />
        {selectedRegistration && (
          <RefundDailog
            event={event}
            registration={selectedRegistration}
            open={dialog?.kind === 'refund'}
            onClose={closeDialog}
          />
        )}
        {selectedRegistration && (
          <CancelDialog
            admin
            event={event}
            open={dialog?.kind === 'cancel'}
            onClose={closeDialog}
            onCancel={handleCancel}
            registration={selectedRegistration}
          />
        )}
      </Suspense>
    </Box>
  )
}
