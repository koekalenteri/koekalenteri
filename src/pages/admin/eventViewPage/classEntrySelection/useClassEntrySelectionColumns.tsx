import type { GridActionsCellItemProps, GridColDef } from '@mui/x-data-grid'
import type { ReactElement } from 'react'
import type { PricedDogEvent, Registration, RegistrationDate } from '@/types'
import DragIndicatorOutlined from '@mui/icons-material/DragIndicatorOutlined'
import EditOutlined from '@mui/icons-material/EditOutlined'
import EmailOutlined from '@mui/icons-material/EmailOutlined'
import EventBusyOutlined from '@mui/icons-material/EventBusyOutlined'
import LowPriorityOutlined from '@mui/icons-material/LowPriorityOutlined'
import OpenInNewOutlined from '@mui/icons-material/OpenInNewOutlined'
import RequestQuoteOutlined from '@mui/icons-material/RequestQuoteOutlined'
import SpeakerNotesOutlined from '@mui/icons-material/SpeakerNotesOutlined'
import SwapHorizOutlined from '@mui/icons-material/SwapHorizOutlined'
import WarningAmberOutlined from '@mui/icons-material/WarningAmberOutlined'
import CircularProgress from '@mui/material/CircularProgress'
import Link from '@mui/material/Link'
import Tooltip from '@mui/material/Tooltip'
import { GridActionsCellItem } from '@mui/x-data-grid'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { breedAbbreviation, koiranetUrl } from '@/lib/dog'
import {
  eventDayKey,
  formatTypeOf,
  getEventStateForClass,
  isEventOngoing,
  isEventOver,
  registrationDatesOutsideClass,
} from '@/lib/event'
import { scoresAtPosts } from '@/lib/liveFormat'
import { getPaymentPicture } from '@/lib/payment'
import {
  GROUP_KEY_CANCELLED,
  GROUP_KEY_RESERVE,
  getLastEmailText,
  getRegistrationClass,
  getRegistrationGroupKey,
  isPredefinedReason,
} from '@/lib/registration'
import { groupMoveError } from '@/lib/registrationGroups'
import { placementsFor, shownEventResult } from '@/lib/results'
import { isConfirmedEvent } from '@/lib/typeGuards'
import GroupColors from './GroupColors'
import RegistrationIcons from './RegistrationIcons'

interface RegistrationActionCallbacks {
  openEditDialog?: (id: string) => void
  cancelRegistration?: (id: string) => void
  refundRegistration?: (id: string) => void
  requestPayment?: (id: string) => void
  moveToGroup?: (id: string) => void
  moveToPosition?: (id: string) => void
  moveToReserve?: (id: string) => void
  moveToParticipants?: (id: string) => void
  sendMessage?: (id: string) => void
  editInternalNotes?: (id: string) => void
  pendingMoveId?: string
  actionsDisabled?: boolean
  movementDisabled?: boolean
  /** The payment request has its own window, the week after the trial (KOE-1589). */
  paymentRequestDisabled?: boolean
  canMoveReserveToPosition?: boolean
  canMoveToPosition?: (registration: Registration) => boolean
}

interface RegistrationActionsOptions {
  available: RegistrationDate[]
  callbacks?: RegistrationActionCallbacks
  event: PricedDogEvent
  row: Registration
  t: (key: string) => string
}

const spinnerOr = (icon: ReactElement, pending: boolean) => (pending ? <CircularProgress size={18} /> : icon)

const getParticipantMovementActions = ({
  available,
  callbacks,
  event,
  isPendingMove,
  row,
  t,
}: RegistrationActionsOptions & { isPendingMove: boolean }): ReactElement<GridActionsCellItemProps>[] => {
  const actions: ReactElement<GridActionsCellItemProps>[] = []

  if (available.length > 1) {
    actions.push(
      <GridActionsCellItem
        key="moveToGroup"
        disabled={isPendingMove || Boolean(callbacks?.movementDisabled)}
        icon={spinnerOr(<SwapHorizOutlined fontSize="small" />, isPendingMove)}
        label={t('registration.actions.moveToGroup')}
        onClick={() => callbacks?.moveToGroup?.(row.id)}
        showInMenu
      />
    )
  }

  actions.push(
    <GridActionsCellItem
      key="moveToPosition"
      disabled={isPendingMove || Boolean(callbacks?.movementDisabled) || callbacks?.canMoveToPosition?.(row) === false}
      icon={spinnerOr(<LowPriorityOutlined fontSize="small" />, isPendingMove)}
      label={t('registration.actions.moveToPosition')}
      onClick={() => callbacks?.moveToPosition?.(row.id)}
      showInMenu
    />,
    <GridActionsCellItem
      key="moveToReserve"
      disabled={
        isPendingMove ||
        Boolean(callbacks?.movementDisabled) ||
        // The dog's own class decides, as on the server (`groupMoveError`, KOE-1722), not the event's state.
        !!groupMoveError(
          event,
          getEventStateForClass(event, getRegistrationClass(row, event)),
          getRegistrationGroupKey(row),
          GROUP_KEY_RESERVE
        )
      }
      icon={spinnerOr(<LowPriorityOutlined fontSize="small" />, isPendingMove)}
      label={t('registration.actions.moveToReserve')}
      onClick={() => callbacks?.moveToReserve?.(row.id)}
      showInMenu
    />
  )

  return actions
}

const getReserveMovementActions = ({
  callbacks,
  isPendingMove,
  row,
  t,
}: RegistrationActionsOptions & { isPendingMove: boolean }): ReactElement<GridActionsCellItemProps>[] => [
  <GridActionsCellItem
    key="moveToParticipants"
    disabled={isPendingMove || Boolean(callbacks?.movementDisabled)}
    icon={spinnerOr(<SwapHorizOutlined fontSize="small" />, isPendingMove)}
    label={t('registration.actions.moveToParticipants')}
    onClick={() => callbacks?.moveToParticipants?.(row.id)}
    showInMenu
  />,
  <GridActionsCellItem
    key="moveToPosition"
    disabled={isPendingMove || Boolean(callbacks?.movementDisabled) || callbacks?.canMoveReserveToPosition === false}
    icon={spinnerOr(<LowPriorityOutlined fontSize="small" />, isPendingMove)}
    label={t('registration.actions.moveToPosition')}
    onClick={() => callbacks?.moveToPosition?.(row.id)}
    showInMenu
  />,
]

const getCancelledMovementActions = ({
  callbacks,
  isPendingMove,
  row,
  t,
}: RegistrationActionsOptions & { isPendingMove: boolean }): ReactElement<GridActionsCellItemProps>[] => [
  <GridActionsCellItem
    key="moveToReserve"
    disabled={isPendingMove || Boolean(callbacks?.movementDisabled)}
    icon={spinnerOr(<LowPriorityOutlined fontSize="small" />, isPendingMove)}
    label={t('registration.actions.moveToReserve')}
    onClick={() => callbacks?.moveToReserve?.(row.id)}
    showInMenu
  />,
]

const getMovementActions = (options: RegistrationActionsOptions & { groupKey: string; isPendingMove: boolean }) => {
  if (options.groupKey === GROUP_KEY_RESERVE) return getReserveMovementActions(options)
  if (options.groupKey === GROUP_KEY_CANCELLED) return getCancelledMovementActions(options)
  return getParticipantMovementActions(options)
}

const createRegistrationActions = (options: RegistrationActionsOptions): ReactElement<GridActionsCellItemProps>[] => {
  const { callbacks, event, row, t } = options
  const actionsDisabled = Boolean(callbacks?.actionsDisabled)
  const groupKey = getRegistrationGroupKey(row)
  const isPendingMove = callbacks?.pendingMoveId === row.id
  const actions = getMovementActions({ ...options, groupKey, isPendingMove })
  // The secretary's row is read without its open payments loaded (the list does not BatchGet every
  // registration's open transactions), so the picture never holds the payment request back on its
  // own; PaymentCreate decides when the link is opened, with a 409 for a payment truly in progress.
  const payment = getPaymentPicture(event, row, [])

  // The overpaid part of a participant's fee is refundable too, and the trial being over does not
  // close it (KOE-1382): the money is the entrant's regardless of what the calendar says.
  const refundable = payment.canRefund || (isConfirmedEvent(event) && payment.canRefundExcess)
  if (refundable) {
    actions.push(
      <GridActionsCellItem
        key="refund"
        icon={<EventBusyOutlined fontSize="small" />}
        label={t('registration.actions.refundPayment')}
        onClick={() => callbacks?.refundRegistration?.(row.id)}
        showInMenu
      />
    )
  }

  actions.push(
    // Opening is reading, not acting: an entry of a trial that is over stays readable, and the dialog
    // itself locks its fields (KOE-1388).
    <GridActionsCellItem
      key="edit"
      icon={<EditOutlined fontSize="small" />}
      label={t('registration.actions.edit')}
      onClick={() => callbacks?.openEditDialog?.(row.id)}
      showInMenu
    />
  )

  if (groupKey !== GROUP_KEY_CANCELLED) {
    actions.push(
      <GridActionsCellItem
        key="cancel"
        disabled={actionsDisabled}
        icon={<EventBusyOutlined fontSize="small" />}
        label={t('registration.actions.cancel')}
        onClick={() => callbacks?.cancelRegistration?.(row.id)}
        showInMenu
      />
    )
  }

  actions.push(
    <GridActionsCellItem
      key="editInternalNotes"
      disabled={actionsDisabled}
      icon={<SpeakerNotesOutlined fontSize="small" />}
      label={t('registration.actions.editInternalNotes')}
      onClick={() => callbacks?.editInternalNotes?.(row.id)}
      showInMenu
    />,
    <GridActionsCellItem
      key="sendMessage"
      disabled={actionsDisabled}
      icon={<EmailOutlined fontSize="small" />}
      label={t('registration.actions.sendMessage')}
      onClick={() => callbacks?.sendMessage?.(row.id)}
      showInMenu
    />
  )

  if (payment.canPay) {
    actions.push(
      <GridActionsCellItem
        key="requestPayment"
        disabled={Boolean(callbacks?.paymentRequestDisabled)}
        icon={<RequestQuoteOutlined fontSize="small" />}
        label={t('registration.actions.requestPayment')}
        onClick={() => callbacks?.requestPayment?.(row.id)}
        showInMenu
      />
    )
  }

  return actions
}

export function useClassEntrySelectionColumns(
  available: RegistrationDate[],
  event: PricedDogEvent,
  callbacks?: RegistrationActionCallbacks,
  registrations: Registration[] = [],
  /** The grid spans every class, so each row has to name its own (KOE-912). */
  showClass = false
) {
  const { t } = useTranslation()

  // Days whose draw has begun: a dog still on its working-order number needs flagging only where an
  // entered number exists to collide with (KOE-1288) — same rule as the public preview (KOE-1218).
  const drawnDates = useMemo(() => {
    const keys = new Set<string>()
    for (const reg of registrations) {
      if (!reg.cancelled && reg.startGroup?.date) keys.add(eventDayKey(reg.startGroup.date))
    }
    return keys
  }, [registrations])

  const createColumnDefinitions = useCallback(() => {
    const columnConfigs: Array<Partial<GridColDef<Registration>> & { field: string }> = [
      {
        cellClassName: 'nopad',
        display: 'flex',
        field: 'dates',
        headerName: '',
        minWidth: 56,
        renderCell: (p) => {
          const outside = p.row.cancelled ? [] : registrationDatesOutsideClass(event, p.row.class, p.row.dates)
          return (
            <>
              <DragIndicatorOutlined />
              {outside.length ? (
                <Tooltip
                  title={t(p.row.class ? 'eventManagement.datesOutsideClass' : 'eventManagement.datesOutsideEvent', {
                    class: p.row.class,
                    dates: outside.map((rd) => t('dateFormat.date', { date: rd.date })).join(', '),
                  })}
                >
                  <WarningAmberOutlined color="warning" />
                </Tooltip>
              ) : (
                <GroupColors available={available} selected={p.row.dates} />
              )}
            </>
          )
        },
        width: 56,
      },
      {
        align: 'right',
        cellClassName: 'nopad',
        field: 'number',
        headerAlign: 'right',
        headerClassName: 'nopad',
        headerName: '#',
        minWidth: 30,
        renderCell: (p) => {
          // The frozen, published number wins over the working order (KOE-1017): once numbers are
          // out, this column shows the truth the public list carries — for cancelled dogs too.
          const n = p.row.startGroup?.number ?? p.row.group?.number
          if (!n) return ''
          if (!Number.isInteger(n)) return <CircularProgress size={10} thickness={5} />
          const pending =
            !p.row.startGroup &&
            !p.row.cancelled &&
            p.row.group?.date != null &&
            drawnDates.has(eventDayKey(p.row.group.date))
          if (!pending) return `${n}`
          return (
            <Tooltip title={t('startList.numberPending')}>
              <span>
                <WarningAmberOutlined color="warning" sx={{ fontSize: '1rem', mr: 0.25, verticalAlign: 'text-top' }} />
                {`${n}`}
              </span>
            </Tooltip>
          )
        },
        width: 48,
      },
      {
        field: 'dog.name',
        flex: 1,
        headerName: t('dog.name'),
        valueGetter: (_value, row) => row.dog.name,
        width: 250,
      },
      {
        field: 'dog.regNo',
        headerName: t('dog.regNo'),
        // A click on the number copies it (useEntryHandlers), so the link is an icon of its own (KOE-856).
        // It comes first: a long foreign number is cut at the cell's edge, and would take the icon with it.
        renderCell: (p) => {
          const { name, regNo } = p.row.dog
          if (!regNo) return ''
          return (
            <>
              <Link
                aria-label={t('dog.openInKoiranet', { dog: name || regNo })}
                draggable={false}
                href={koiranetUrl(regNo)}
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                rel="noopener"
                sx={{ mr: 0.5 }}
                tabIndex={p.tabIndex}
                target="_blank"
                title={t('dog.openInKoiranet', { dog: name || regNo })}
              >
                <OpenInNewOutlined sx={{ fontSize: '1rem', verticalAlign: 'text-bottom' }} />
              </Link>
              {regNo}
            </>
          )
        },
        valueGetter: (_value, row) => row.dog.regNo,
        width: 150,
      },
      {
        field: 'dob.breed',
        headerName: t('dog.breed'),
        minWidth: 56,
        valueGetter: (_value, row) => breedAbbreviation(t, row.dog?.breedCode, row.dog?.gender),
        width: 56,
      },
      {
        field: 'handler',
        flex: 1,
        headerName: t('handler'),
        valueGetter: (_value, row) => row.handler?.name,
        width: 150,
      },
      {
        field: 'lastEmail',
        flex: 1,
        headerName: t('eventManagement.participantSelection.lastMessage'),
        valueGetter: (_value, row) => getLastEmailText(row.lastEmail, t),
        width: 130,
      },
      {
        align: 'center',
        field: 'icons',
        headerName: '',
        renderCell: (p) => <RegistrationIcons event={event} reg={p.row} />,
        width: 260, // icons * 20 + 20 for padding
      },
      {
        cellClassName: 'nopad',
        field: 'actions',
        getActions: (p) =>
          createRegistrationActions({ available, callbacks, event, row: p.row, t: t as (key: string) => string }),
        headerName: '',
        minWidth: 44,
        type: 'actions',
        width: 44,
      },
    ]

    if (showClass) {
      columnConfigs.splice(2, 0, {
        field: 'class',
        headerName: t('startListExport.class'),
        minWidth: 56,
        valueGetter: (_value, row) => getRegistrationClass(row, event),
        width: 56,
      })
    }

    // Apply common properties to all columns
    return columnConfigs.map((config) => ({
      ...config,
      sortable: false, // Common property for all columns
    })) as GridColDef<Registration>[]
  }, [available, callbacks, drawnDates, event, showClass, t])

  const placements = useMemo(() => placementsFor(registrations, event), [event, registrations])

  return useMemo(() => {
    const entryColumns = createColumnDefinitions()

    const participantColumns = [...entryColumns]

    // KOE-72: once results are being recorded, the secretary's own participant list shows them. Not
    // before the dogs run, when the column could only ever be empty.
    if (isEventOngoing(event) || isEventOver(event)) {
      participantColumns.splice(-2, 0, {
        field: 'result',
        headerName: t('results.column.result'),
        minWidth: 70,
        sortable: false,
        // Kennelliitto's spelling, as KoiraNet lists it: `A1` fits the column where `NOME-A1` did not (KOE-1592).
        valueGetter: (_value, row) =>
          shownEventResult(row.eventResult?.result, formatTypeOf(event), row.class ?? undefined) ?? '',
        width: 70,
      })
      // Derived from the registrations held here, so it follows every move without being stored.
      if (scoresAtPosts(formatTypeOf(event))) {
        participantColumns.splice(-2, 0, {
          field: 'placement',
          headerName: t('results.column.placement'),
          minWidth: 56,
          sortable: false,
          valueGetter: (_value, row) => placements.get(row.id) ?? '',
          width: 56,
        })
      }
    }

    const cancelledColumns = [...participantColumns]
    cancelledColumns.splice(-2, 0, {
      field: 'cancelReason',
      headerName: t('registration.cancelDialog.reason'),
      minWidth: 144,
      sortable: false,
      valueFormatter: (v: string) => (isPredefinedReason(v) ? t(`registration.cancelReason.${v}`) : v),
      width: 144,
    })

    return { cancelledColumns, entryColumns, participantColumns }
  }, [t, createColumnDefinitions, event, placements])
}
