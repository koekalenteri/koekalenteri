import type { Theme } from '@mui/material'
import type { GridRowParams, GridRowSelectionModel } from '@mui/x-data-grid'
import type { DogEvent } from '../../types'
import AddCircleOutline from '@mui/icons-material/AddCircleOutlined'
import ContentCopyOutlined from '@mui/icons-material/ContentCopyOutlined'
import DeleteOutline from '@mui/icons-material/DeleteOutlined'
import DriveFileMoveOutlined from '@mui/icons-material/DriveFileMoveOutlined'
import EditOutlined from '@mui/icons-material/EditOutlined'
import FormatListNumberedOutlined from '@mui/icons-material/FormatListNumberedOutlined'
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined'
import FormControlLabel from '@mui/material/FormControlLabel'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import useMediaQuery from '@mui/material/useMediaQuery'
import { useAtom, useAtomValue } from 'jotai'
import { useResetAtom } from 'jotai/utils'
import { useConfirm } from 'material-ui-confirm'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { formatDistance } from '../../i18n/dates'
import { reportError } from '../../lib/client/error'
import { firstSelectedRow, rowSelectionModel } from '../../lib/datagrid'
import { apiStage, copyTargets, isDevEnv } from '../../lib/env'
import { hasEntryStarted, isEventDeletable, localizedEventName } from '../../lib/event'
import { isConfirmedEvent } from '../../lib/typeGuards'
import { Path } from '../../routeConfig'
import AutocompleteSingle from '../components/AutocompleteSingle'
import StyledDataGrid from '../components/StyledDataGrid'
import { isAdminAtom, languageAtom } from '../state'
import { useRecentUpdateRowClassName } from '../state/recentUpdates'
import FullPageFlex from './components/FullPageFlex'
import { QuickSearchToolbar } from './components/QuickSearchToolbar'
import AutoButton from './eventListPage/AutoButton'
import CopyToEnvironmentDialog from './eventListPage/CopyToEnvironmentDialog'
import useEventListColumns from './eventListPage/columns'
import {
  adminCurrentEventAtom,
  adminEventColumnsAtom,
  adminEventFilterTextAtom,
  adminEventIdAtom,
  adminEventOrganizerIdAtom,
  adminNewEventAtom,
  adminShowFinishedEventsAtom,
  useAdminEventActions,
} from './state'
import { adminUserEventOrganizersAtom, adminUserFilteredEventsAtom } from './state/derivedAtoms'

export const canViewEvent = (event?: Pick<DogEvent, 'state'>): boolean => isConfirmedEvent(event)

export const getEventDoubleClickPath = (
  event: Pick<DogEvent, 'entries' | 'entryStartDate' | 'id' | 'state'>,
  now = new Date()
): string =>
  canViewEvent(event) && (hasEntryStarted(event, now) || (event.entries ?? 0) > 0)
    ? Path.admin.viewEvent(event.id)
    : Path.admin.editEvent(event.id)

export default function EventListPage() {
  const confirm = useConfirm()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const [showFinished, setShowFinished] = useAtom(adminShowFinishedEventsAtom)
  const [searchText, setSearchText] = useAtom(adminEventFilterTextAtom)
  const [selectedEventID, setSelectedEventID] = useAtom(adminEventIdAtom)
  const [visibilityModel, setVisibilityModel] = useAtom(adminEventColumnsAtom)
  const selectedEvent = useAtomValue(adminCurrentEventAtom)
  const language = useAtomValue(languageAtom)
  const actions = useAdminEventActions()
  const columns = useEventListColumns()
  const orgs = useAtomValue(adminUserEventOrganizersAtom)
  const [orgId, setOrgId] = useAtom(adminEventOrganizerIdAtom)
  const getRowClassName = useRecentUpdateRowClassName('admin:event')
  // order matters here, need to use dependencies before this one
  const events = useAtomValue(adminUserFilteredEventsAtom)
  const options = useMemo(() => [{ id: '', name: t('all') }, ...orgs], [orgs, t])
  const newEvent = useAtomValue(adminNewEventAtom)
  const resetNewEvent = useResetAtom(adminNewEventAtom)
  const isAdmin = useAtomValue(isAdminAtom)
  // A phone's toolbar has room for five captions; copying between environments and bookkeeping are desk work
  const phone = useMediaQuery((theme: Theme) => theme.breakpoints.down('sm'))
  // prod copies to test and dev, test and dev to each other, nothing to prod (KOE-1471)
  const copyToTargets = useMemo(() => (isAdmin && !phone ? copyTargets(apiStage()) : []), [isAdmin, phone])
  const [copyToOpen, setCopyToOpen] = useState(false)
  const openCopyTo = useCallback(() => setCopyToOpen(true), [])
  const closeCopyTo = useCallback(() => setCopyToOpen(false), [])

  const deleteAction = useCallback(() => {
    void confirm({
      cancellationText: t('cancel'),
      confirmationText: t('delete'),
      description: t('deleteEventText'),
      title: t('confirmTitle'),
    })
      .then(async ({ confirmed }) => {
        if (confirmed) {
          await actions.deleteCurrent()
        }
      })
      .catch(reportError)
  }, [actions, confirm, t])

  /**
   * Whether another new event may take the place of the unfinished one, which `replaceText` answers yes to.
   * The other answer opens the unfinished event instead. A question only closed, with Esc or a click
   * outside it, is no answer: the draft stays, and so does the secretary (KOE-1786).
   */
  const mayReplaceDraft = useCallback(
    async (
      question: 'eventDraft.description' | 'eventDraft.descriptionCopy',
      replaceText: string
    ): Promise<boolean> => {
      if (!newEvent.modifiedAt) return true
      const { reason } = await confirm({
        cancellationText: replaceText,
        confirmationText: t('unsavedChanges.stay'),
        description: t(question, { ago: formatDistance(newEvent.modifiedAt, i18n.language) }),
        title: t('confirmTitle'),
      })
      if (reason === 'confirm') void navigate(Path.admin.newEvent)
      return reason === 'cancel'
    },
    [confirm, i18n.language, navigate, newEvent.modifiedAt, t]
  )
  const createAction = useCallback(async () => {
    if (!(await mayReplaceDraft('eventDraft.description', t('eventDraft.createNew')))) return
    if (newEvent.modifiedAt) resetNewEvent()
    void navigate(Path.admin.newEvent)
  }, [mayReplaceDraft, navigate, newEvent.modifiedAt, resetNewEvent, t])
  const editAction = useCallback(() => navigate(Path.admin.editEvent(selectedEventID)), [navigate, selectedEventID])
  const copyAction = useCallback(async () => {
    if (!(await mayReplaceDraft('eventDraft.descriptionCopy', t('copy')))) return
    if (await actions.copyCurrent()) void navigate(Path.admin.newEvent)
  }, [actions, mayReplaceDraft, navigate, t])
  const viewAction = useCallback(() => navigate(Path.admin.viewEvent(selectedEventID)), [navigate, selectedEventID])
  const paymentReportAction = useCallback(
    () => navigate(Path.admin.eventPaymentReport(selectedEventID)),
    [navigate, selectedEventID]
  )

  // The row the pointer landed on, not the selection: a double click's own click has not settled
  // the selected event yet, so reading state here left the first double click doing nothing.
  const handleDoubleClick = useCallback(
    (params: GridRowParams<DogEvent>) => navigate(getEventDoubleClickPath(params.row)),
    [navigate]
  )

  const handleSelectionModeChange = useCallback(
    (selection: GridRowSelectionModel) => {
      const selected = firstSelectedRow(selection)
      const value = typeof selected === 'string' ? selected : undefined
      setSelectedEventID(value)
    },
    [setSelectedEventID]
  )

  const onChange = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => setSearchText(event.target.value),
    [setSearchText]
  )

  const clearSearch = useCallback(() => setSearchText(''), [setSearchText])
  const toggleShowFinished = useCallback(
    (_event: React.SyntheticEvent<Element, Event>, checked: boolean) => setShowFinished(checked),
    [setShowFinished]
  )

  useEffect(() => {
    if (orgs.length === 1) {
      setOrgId(orgs[0].id)
    } else if (!orgs.some((org) => org.id === orgId)) {
      setOrgId('')
    }
  }, [orgId, orgs, setOrgId])

  return (
    <FullPageFlex>
      {/* Rows where the captions do not fit on one; on a phone the buttons share a single row (AutoButton). */}
      <Stack direction="row" useFlexGap sx={{ columnGap: { sm: 2, xs: 0 }, flexWrap: { sm: 'wrap', xs: 'nowrap' } }}>
        <AutoButton startIcon={<AddCircleOutline />} onClick={createAction} text={t('createEvent')} />
        <AutoButton startIcon={<EditOutlined />} disabled={!selectedEventID} onClick={editAction} text={t('edit')} />
        <AutoButton
          startIcon={<ContentCopyOutlined />}
          disabled={!selectedEventID}
          onClick={copyAction}
          text={t('copy')}
        />
        {isDevEnv() && (
          <AutoButton
            startIcon={<ContentCopyOutlined />}
            disabled={!selectedEventID}
            onClick={actions.copyCurrentTest}
            text={t('copyTest')}
          />
        )}
        {copyToTargets.length > 0 && (
          <AutoButton
            startIcon={<DriveFileMoveOutlined />}
            disabled={!selectedEventID}
            onClick={openCopyTo}
            text={t('copyToEnvironment')}
          />
        )}
        <AutoButton
          startIcon={<DeleteOutline />}
          disabled={!selectedEventID || !isEventDeletable(selectedEvent, apiStage())}
          onClick={deleteAction}
          text={t('delete')}
        />
        <AutoButton
          startIcon={<FormatListNumberedOutlined />}
          disabled={!selectedEventID || !canViewEvent(selectedEvent)}
          onClick={viewAction}
          text={t('registrations')}
        />
        {/* Here as well as in the event view, which a cancelled trial does not open (KOE-1527). */}
        {!phone && (
          <AutoButton
            startIcon={<ReceiptLongOutlined />}
            disabled={!selectedEventID}
            onClick={paymentReportAction}
            text={t('paymentReport.title')}
          />
        )}
      </Stack>
      {copyToOpen && selectedEvent && (
        <CopyToEnvironmentDialog
          eventName={localizedEventName(selectedEvent, language)}
          onClose={closeCopyTo}
          onCopy={actions.copyCurrentToEnvironment}
          open
          targets={copyToTargets}
        />
      )}
      <StyledDataGrid
        autoPageSize
        columns={columns}
        columnVisibilityModel={visibilityModel}
        getRowClassName={getRowClassName}
        onColumnVisibilityModelChange={setVisibilityModel}
        onRowDoubleClick={handleDoubleClick}
        onRowSelectionModelChange={handleSelectionModeChange}
        rows={events}
        rowSelectionModel={rowSelectionModel(selectedEventID ? [selectedEventID] : [])}
        slots={{ toolbar: QuickSearchToolbar }}
        slotProps={{
          toolbar: {
            children: (
              // The organizer picker keeps a usable width and the switch keeps its label on one line; where
              // both do not fit side by side, the switch drops to the next row, at the right edge.
              <Stack
                direction="row"
                useFlexGap
                sx={{
                  flex: 1,
                  flexWrap: 'wrap',
                  mx: 1,
                  rowGap: 0.5,
                }}
              >
                <AutocompleteSingle
                  disabled={orgs.length < 2}
                  size="small"
                  sx={{ flex: '1 1 200px' }}
                  options={options}
                  label={t('organization')}
                  getOptionLabel={(o) => o.name}
                  renderOption={(props, option) => {
                    return (
                      <li {...props} key={option.id}>
                        {option.name}
                      </li>
                    )
                  }}
                  value={options.find((o) => o.id === orgId) ?? null}
                  onChange={(o) => setOrgId(o?.id ?? '')}
                ></AutocompleteSingle>
                <FormControlLabel
                  sx={{ m: 0, ml: 'auto', pl: 1 }}
                  checked={showFinished}
                  control={<Switch size="small" />}
                  label={t('showFinishedEvents')}
                  labelPlacement="start"
                  name="showFinished"
                  onChange={toggleShowFinished}
                  slotProps={{ typography: { noWrap: true } }}
                />
              </Stack>
            ),
            clearSearch,
            columnSelector: true,
            onChange,
            value: searchText,
          },
        }}
      />
    </FullPageFlex>
  )
}
