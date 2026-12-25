import type { RESET } from 'jotai/utils'
import type { AuditRecord, ConfirmedEvent, DogEvent, Registration } from '@/types'
import Dialog from '@mui/material/Dialog'
import DialogContent from '@mui/material/DialogContent'
import DialogTitle from '@mui/material/DialogTitle'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useConfirm } from 'material-ui-confirm'
import { useSnackbar } from 'notistack'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { releaseFocus } from '@/lib/client/focus'
import { errorSnackbarOptions } from '@/lib/client/snackbar'
import { formatMoney } from '@/lib/money'
import { getDueAfterPriceEdit } from '@/lib/payment'
import { getHandlingPerson } from '@/lib/registration'
import { isConfirmedEvent } from '@/lib/typeGuards'
import { hasChanges } from '@/lib/utils'
import { Path } from '@/routeConfig'
import RegistrationForm from '../../components/RegistrationForm'
import { AuditTrail } from '../components/AuditTrail'
import { useOpenEventViewDialog } from '../state'
import { useAdminRegistrationActions } from '../state/registrations/actions'

interface Props {
  readonly auditTrail?: AuditRecord[]
  readonly changes: boolean
  readonly classDisabled?: boolean
  /** Show the entry without letting it be edited - a trial that is over (KOE-1388). */
  readonly disabled?: boolean
  readonly event: DogEvent
  readonly onClose?: () => void
  readonly open: boolean
  readonly registration?: Registration
  readonly savedRegistration?: Registration
  readonly patchBase?: Registration
  readonly resetRegistration: () => void
  readonly setRegistration: (value: Registration | undefined | typeof RESET) => void
  /** A trial that is over: only the dog's details typed by hand stay open (KOE-1650). */
  readonly typedDogOnly?: boolean
}

export default function RegistrationDialogBase({
  auditTrail,
  changes,
  classDisabled,
  disabled,
  event,
  onClose,
  open,
  registration,
  savedRegistration,
  patchBase,
  resetRegistration,
  setRegistration,
  typedDogOnly,
}: Props) {
  const actions = useAdminRegistrationActions(event.id)
  const confirm = useConfirm()
  const openDialog = useOpenEventViewDialog()
  const { enqueueSnackbar } = useSnackbar()
  const { t } = useTranslation()

  const handleChange = useCallback(
    (newState: Registration) => {
      if (hasChanges(registration, newState)) {
        setRegistration(newState)
      }
    },
    [registration, setRegistration]
  )

  // A save sends no payment request, so an edit that changed the price and left something owed asks
  // whether to write one. The secretary sends it from the message dialog (KOE-1493).
  const offerPaymentRequest = useCallback(
    async (before: Registration, saved: Registration) => {
      const due = isConfirmedEvent(event) ? getDueAfterPriceEdit(event, before, saved) : undefined
      if (due === undefined) return
      const { confirmed } = await confirm({
        cancellationText: t('eventManagement.paymentRequest.decline'),
        confirmationText: t('registration.actions.requestPayment'),
        description: t('eventManagement.paymentRequest.description', { due: formatMoney(due) }),
        title: t('eventManagement.paymentRequest.title'),
      })
      if (confirmed) openDialog({ kind: 'message', recipients: [saved], templateId: 'payment-request' })
    },
    [confirm, event, openDialog, t]
  )

  const handleSave = useCallback(async () => {
    if (!registration || !event) {
      return
    }
    let saved: Registration | undefined
    try {
      saved = patchBase ? await actions.save(registration, patchBase) : await actions.save(registration)
      if (!saved) return
      resetRegistration()
      onClose?.()
    } catch (error) {
      enqueueSnackbar(t('registration.saveFailed'), errorSnackbarOptions)
      console.error(error)
      return
    }
    // The page holds one dialog at a time, so the message can open only once this one has closed.
    if (patchBase) await offerPaymentRequest(patchBase, saved)
  }, [actions, enqueueSnackbar, event, offerPaymentRequest, onClose, patchBase, registration, resetRegistration, t])

  // Internal notes bypass the form's save: an ordinary registration save mails the registrant about
  // the change, and a secretary's note must not reach them. The edited copy is kept in step so that
  // a later form save does not patch the note back to the value it had when the dialog opened.
  const handleInternalNotesChange = useCallback(
    async (internalNotes: string) => {
      if (!registration?.id) return
      setRegistration({ ...registration, internalNotes })
      await actions.putInternalNotes(registration.eventId, registration.id, internalNotes)
    },
    [actions, registration, setRegistration]
  )

  const handleCancel = useCallback(() => {
    resetRegistration()
    onClose?.()
  }, [onClose, resetRegistration])

  // Esc and a click outside: a value the focused field still holds back is delivered before the dialog
  // goes, so an internal note typed just before is saved (KOE-1700).
  const handleClose = useCallback(() => {
    releaseFocus()
    onClose?.()
  }, [onClose])

  const prefix = registration?.cancelled ? 'PERUTTU: ' : ''
  const handlerName = registration ? (getHandlingPerson(registration)?.name ?? '') : ''
  const handlerSuffix = handlerName ? ` / ${handlerName}` : ''
  const title = registration?.dog?.name ? `${prefix}${registration.dog.name}${handlerSuffix}` : ''

  if (!registration) {
    return null
  }

  return (
    <Dialog
      fullWidth
      maxWidth="lg"
      open={open}
      onClose={handleClose}
      aria-labelledby="reg-dialog-title"
      slotProps={{
        paper: {
          sx: {
            '& .MuiDialogTitle-root': {
              fontSize: '1rem',
            },
            m: 1,
            maxHeight: 'calc(100% - 16px)',
            width: 'calc(100% - 16px)',
          },
        },
      }}
    >
      <DialogTitle id="reg-dialog-title">
        <Stack
          direction="row"
          sx={{
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          {title} ({registration.language})
          <Typography variant="caption">
            <a target="_blank" href={Path.registrationFromAdmin(registration)} rel="noopener">
              {registration.id}
            </a>
          </Typography>
        </Stack>
      </DialogTitle>
      <DialogContent dividers sx={{ height: '100%', p: 0 }}>
        <RegistrationForm
          admin
          changes={changes}
          classDisabled={classDisabled}
          disabled={disabled || registration.cancelled}
          event={event as ConfirmedEvent}
          onCancel={handleCancel}
          onChange={handleChange}
          onInternalNotesChange={handleInternalNotesChange}
          onSave={handleSave}
          registration={registration}
          savedRegistration={savedRegistration}
          typedDogOnly={typedDogOnly}
        />
        <AuditTrail auditTrail={auditTrail} />
      </DialogContent>
    </Dialog>
  )
}
