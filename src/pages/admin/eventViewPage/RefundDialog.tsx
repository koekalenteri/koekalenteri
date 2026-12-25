import type { GridRowSelectionModel } from '@mui/x-data-grid'
import type { ParseKeys } from 'i18next'
import type { ChangeEventHandler } from 'react'
import type {
  MinimalEventForCost,
  PublicDogEvent,
  RefundPaymentResponse,
  RefundRegistration,
  Transaction,
} from '@/types'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import FormControl from '@mui/material/FormControl'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormLabel from '@mui/material/FormLabel'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import TextField from '@mui/material/TextField'
import { useSnackbar } from 'notistack'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { APIError } from '@/api/http'
import useDebouncedCallback from '@/hooks/useDebouncedCallback'
import { errorSnackbarOptions } from '@/lib/client/snackbar'
import { getPaymentBalance } from '@/lib/cost'
import { rowSelectionModel } from '@/lib/datagrid'
import { formatMoney } from '@/lib/money'
import {
  getPaymentPicture,
  getRefundableAmount,
  getRefundableBalance,
  isPaytrailRefusal,
  paymentPayerName,
  paytrailErrorText,
} from '@/lib/payment'
import { GROUP_KEY_RESERVE, isDuplicatePayment, trimmedName } from '@/lib/registration'
import { isObject } from '@/lib/utils'
import { NullComponent } from '../../components/NullComponent'
import { PaymentDetails } from '../../components/PaymentDetails'
import StyledDataGrid from '../../components/StyledDataGrid'
import { useAdminRegistrationActions } from '../state/registrations/actions'
import { RefundFooter } from './refundDialog/RefundFooter'
import { useRefundColumns } from './refundDialog/useRefundColumns'

// Translation keys of the snackbar shown after a refund call, by [status]_[provider]
const successMessageKeys: Record<string, ParseKeys<'translation'>> = {
  default: 'registration.refundDialog.error.default',
  ok_default: 'registration.refundDialog.status.ok',
  'ok_email refund': 'registration.refundDialog.status.okEmail',
  pending_default: 'registration.refundDialog.status.pending',
  'pending_email refund': 'registration.refundDialog.status.pendingEmail',
}

const refundTextKey = (excessOnly: boolean, canHaveHandlingCosts: boolean) => {
  if (excessOnly) return 'registration.refundDialog.excessText'
  return canHaveHandlingCosts ? 'registration.refundDialog.costsText' : 'registration.refundDialog.noCostsText'
}

interface Props {
  /** The trial's fee is what the payment is measured against: it tells whether a part was paid over. */
  readonly event: PublicDogEvent & MinimalEventForCost
  readonly registration: RefundRegistration
  readonly open?: boolean
  readonly onClose?: () => void
}

/**
 * What the refund returns: the part paid over the fee alone (KOE-1382), or the selected payment
 * less whatever handling fee the secretary keeps.
 */
type RefundMode = 'excess' | 'payment'

/** How much the server says is left, when it refused the refund as too large (KOE-1614). */
const remainingOfRefusal = (body: unknown): number | undefined =>
  isObject(body) && typeof body.remaining === 'number' ? body.remaining : undefined

const DEFAULT_HANDLING_COST = 500
/** A payment charged twice keeps nothing by default, whatever its group: the app let it through (KOE-1693). */
const defaultHandlingCost = (registration: RefundRegistration) =>
  !isDuplicatePayment(registration) &&
  (registration.group?.key ?? GROUP_KEY_RESERVE) !== GROUP_KEY_RESERVE &&
  registration.refundHandlingCost === undefined
    ? DEFAULT_HANDLING_COST
    : 0
const defaultRefundMode = (excessAvailable: boolean): RefundMode => (excessAvailable ? 'excess' : 'payment')

/**
 * The payment the overpaid part is returned from, when there are several (KOE-1382): the latest one
 * that covers it, as the overpayment is most often the last payment made, else the largest.
 */
const paymentForExcess = (payments: Transaction[], excessCents: number): Transaction | undefined => {
  const latestFirst = [...payments].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
  return latestFirst.find((t) => t.amount >= excessCents) ?? [...payments].sort((a, b) => b.amount - a.amount)[0]
}

export const RefundDailog = ({ event, open, registration, onClose }: Props) => {
  const { t } = useTranslation()
  const { enqueueSnackbar } = useSnackbar()
  const [loading, setLoading] = useState<boolean>(false)
  const [loadedId, setLoadedId] = useState<string>('')
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [selection, setSelection] = useState<GridRowSelectionModel>()
  const [handlingCost, setHandlingCost] = useState<number>(defaultHandlingCost(registration))
  const [internalNotes, setInternalNotes] = useState(registration.internalNotes ?? '')
  const balance = useMemo(() => getPaymentBalance(event, registration), [event, registration])
  // In a cancelled trial too: the overpaid part is the entrant's whatever the trial's state (KOE-1552).
  const excessAvailable = getPaymentPicture(event, registration, []).canRefundExcess
  const [refundMode, setRefundMode] = useState<RefundMode>(defaultRefundMode(excessAvailable))
  const excessOnly = excessAvailable && refundMode === 'excess'
  const excessCents = Math.round(balance.excess * 100)
  const actions = useAdminRegistrationActions(registration.eventId)
  const columns = useRefundColumns()

  const okTransactions = useMemo(() => transactions.filter((t) => t.status === 'ok'), [transactions])

  const selectedTransactions = useMemo(
    () => okTransactions.filter((t) => selection?.ids.has(t.transactionId)),
    [selection, okTransactions]
  )

  const total = useMemo(() => getRefundableBalance(transactions), [transactions])

  const canHaveHandlingCosts = selectedTransactions.some((t) => !!t.items)
  // One payment is selected at a time. What goes back: the excess of what was paid over the fee,
  // capped by what the payment can give, or that less the handling fee. The server refuses by the same rule.
  const [selectedTransaction] = selectedTransactions
  const refundBase = selectedTransaction ? getRefundableAmount(selectedTransaction, transactions) : 0
  const refundTotal = excessOnly ? Math.min(excessCents, refundBase) : refundBase - handlingCost
  // The refund follows the payment, whose payer may be another than the entry's now (KOE-1765).
  const payer = selectedTransaction && paymentPayerName(selectedTransaction)
  const currentPayer = trimmedName(registration.payer)
  // openPayments/openRefunds are part of the key: a pending refund no longer bumps refundStatus or
  // updatedAt on its own (KOE-1529), so without them the dialog would not reload its transaction
  // list once a refund the secretary just started actually settles.
  const registrationVersion = registration
    ? `${registration.id}:${registration.updatedAt?.getTime() ?? ''}:${registration.paymentStatus ?? ''}:${registration.refundStatus ?? ''}:${(registration.openPayments ?? []).join(',')}:${(registration.openRefunds ?? []).join(',')}`
    : ''

  useEffect(() => {
    if (!open || !registration || registrationVersion === loadedId || loading) return

    setLoading(true)

    actions
      .transactions(registration.eventId, registration.id)
      .then((loaded) => {
        setTransactions((loaded ?? []).filter((t) => t.status !== 'fail' && t.status !== 'new'))
        setLoading(false)
        setLoadedId(registrationVersion)
      })
      .catch(() => {
        setTransactions([])
        setLoading(false)
        setLoadedId(registrationVersion)
      })
  }, [actions, loadedId, loading, open, registration, registrationVersion])

  useEffect(() => {
    const payments = okTransactions.filter((t) => t.type === 'payment')
    if (payments.length === 1) {
      const [payment] = payments
      if (payment.transactionId) {
        setSelection(rowSelectionModel([payment.transactionId]))
      }
      if (!payment.items && handlingCost) {
        setHandlingCost(0)
      }
    } else if (excessOnly && payments.length > 1) {
      // With nothing selected the excess refund reads "-" and its button stays disabled, and
      // nothing on the dialog says a row has to be picked first. A row the secretary picked stays.
      const payment = paymentForExcess(payments, excessCents)
      if (payment) setSelection((current) => (current?.ids.size ? current : rowSelectionModel([payment.transactionId])))
    }
  }, [excessCents, excessOnly, handlingCost, okTransactions])

  useEffect(() => {
    setInternalNotes(registration.internalNotes ?? '')
  }, [registration.internalNotes])

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset local edits when switching registrations
  useEffect(() => {
    setHandlingCost(defaultHandlingCost(registration))
    setRefundMode(defaultRefundMode(excessAvailable))
  }, [registration.id, registration.refundHandlingCost, registration.group?.key, excessAvailable])

  const dispatchNotesChange = useDebouncedCallback(async (notes: string) => {
    await actions.putInternalNotes(registration.eventId, registration.id, notes)
  }, 1000)

  const handleNotesChange = useCallback<ChangeEventHandler<HTMLTextAreaElement>>(
    (e) => {
      const newValue = e.target.value
      setInternalNotes(newValue)
      dispatchNotesChange(newValue)
    },
    [dispatchNotesChange]
  )

  const handleCostChange = useCallback((value?: number) => setHandlingCost(value ?? 0), [])
  const handleModeChange = useCallback<ChangeEventHandler<HTMLInputElement>>(
    (e) => setRefundMode(e.target.value === 'excess' ? 'excess' : 'payment'),
    []
  )

  const handleClose = useCallback(() => {
    setLoading(false)
    setLoadedId('')
    setTransactions([])
    setSelection(undefined)
    onClose?.()
  }, [onClose])

  const showSuccessMessage = useCallback(
    (response: RefundPaymentResponse) => {
      // Cast to our defined types for better type safety
      const status = response?.status ?? 'default'
      const provider = response?.provider ?? 'default'

      // Try specific key first
      const messageKey = `${status}_${provider}`

      // Use a safer approach with explicit fallback chain
      let message: ParseKeys<'translation'>

      // Check if the specific key exists in our messages
      if (messageKey in successMessageKeys) {
        message = successMessageKeys[messageKey]
      } else if (`${status}_default` in successMessageKeys) {
        // Try the default provider for this status
        message = successMessageKeys[`${status}_default`]
      } else {
        // Fall back to the default message
        message = successMessageKeys.default
      }

      // Only show success variant for ok or pending status
      const variant = status === 'ok' || status === 'pending' ? 'success' : 'error'
      enqueueSnackbar(t(message), { variant })

      // Close dialog for successful refunds
      if (status === 'ok' || status === 'pending') {
        handleClose()
      }
    },
    [enqueueSnackbar, handleClose, t]
  )

  // Helper function to extract remaining balance from error details
  const extractRemainingBalance = useCallback(
    (errorBody?: string): string | null => {
      if (!errorBody) return null

      try {
        const details = JSON.parse(errorBody)

        if (details?.message === 'Refund amount exceeds the remaining refund balance') {
          const remaining = details?.meta?.invalidRefunds?.[0]?.remainingRefundBalance
          // The remaining balance is in cents, so divide by 100 to get euros
          return remaining ? formatMoney(remaining / 100) : t('registration.refundDialog.error.unknownAmount')
        }

        return null
      } catch {
        return null
      }
    },
    [t]
  )

  const extractRefundErrorMessage = useCallback(
    (error: APIError): string | null => {
      // Only a refusal the API marks as Paytrail's: its own errors also answer `{ error }`.
      if (!isPaytrailRefusal(error.body)) return null

      // Paytrail's own words, JSON or not, in the trail's sentence for the refusal, in the reader's
      // language; never a text the API wrote in Finnish (KOE-1511).
      return t('audit.messages.refundPaytrailFailed', {
        error: paytrailErrorText(error.body.error) ?? t('audit.unknownError'),
        status: error.status,
      })
    },
    [t]
  )

  const handleRefundError = useCallback(
    (error: unknown) => {
      // Early return if not an API error
      if (!(error instanceof APIError)) return

      // Handle specific error types
      switch (error.status) {
        case 404: {
          // Transaction not found error
          enqueueSnackbar(t('registration.refundDialog.error.notFound'), errorSnackbarOptions)
          return
        }

        case 400: {
          // Check for refund balance error
          const remainingAmount = isObject(error.body) ? extractRemainingBalance(error.body?.error) : null
          if (remainingAmount) {
            enqueueSnackbar(
              t('registration.refundDialog.error.balance', { remaining: remainingAmount }),
              errorSnackbarOptions
            )
            return
          }
          break
        }

        case 422: {
          // Refused before Paytrail: another refund got there first, and the list here is behind.
          const remaining = remainingOfRefusal(error.body)
          if (remaining !== undefined) {
            enqueueSnackbar(
              t('registration.refundDialog.error.balance', { remaining: formatMoney(remaining / 100) }),
              errorSnackbarOptions
            )
            return
          }
          break
        }
      }

      const message = extractRefundErrorMessage(error)
      if (message) {
        enqueueSnackbar(message, errorSnackbarOptions)
        return
      }

      // Default error message for all other cases
      enqueueSnackbar(t('registration.refundDialog.error.default'), errorSnackbarOptions)
    },
    [enqueueSnackbar, extractRefundErrorMessage, extractRemainingBalance, t]
  )

  const handleRefund = useCallback(async () => {
    if (!selectedTransactions.length) return

    const transaction = selectedTransactions[0]

    try {
      const response = await actions.refund(
        registration,
        transaction.transactionId,
        refundTotal,
        excessOnly ? 0 : handlingCost
      )
      if (!response || response.status === 'fail') {
        // For failed refunds, show the default error message
        enqueueSnackbar(t('registration.refundDialog.error.default'), errorSnackbarOptions)
      } else {
        showSuccessMessage(response)
      }
    } catch (error) {
      handleRefundError(error)
    }
  }, [
    selectedTransactions,
    refundTotal,
    excessOnly,
    handlingCost,
    actions,
    registration,
    showSuccessMessage,
    handleRefundError,
    enqueueSnackbar,
    t,
  ])

  return (
    <Dialog open={!!open} maxWidth="md" fullWidth>
      <DialogTitle>
        {t('registration.refundDialog.title', {
          dogName: registration.dog.name || registration.dog.regNo,
        })}
      </DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 1 }}>{t('registration.refundDialog.text')}</DialogContentText>
        {excessAvailable && (
          <FormControl sx={{ mb: 1 }}>
            <FormLabel id="refund-mode-label">
              {t('registration.refundDialog.excessTitle', {
                cost: formatMoney(balance.cost),
                paid: formatMoney(balance.paid),
              })}
            </FormLabel>
            <RadioGroup
              aria-labelledby="refund-mode-label"
              name="refundMode"
              onChange={handleModeChange}
              value={refundMode}
            >
              <FormControlLabel
                control={<Radio size="small" />}
                label={t('registration.refundDialog.excessOnly', { amount: formatMoney(balance.excess) })}
                value="excess"
              />
              <FormControlLabel
                control={<Radio size="small" />}
                label={t('registration.refundDialog.wholePayment')}
                value="payment"
              />
            </RadioGroup>
          </FormControl>
        )}
        {/* The cart as it is now, not as it was when the fee was paid (KOE-1103): an edit since
            then shows directly against what the transactions table below says was paid. */}
        <PaymentDetails event={event} registration={registration} includePayable />
        <StyledDataGrid
          loading={loading}
          checkboxSelection
          columns={columns}
          disableColumnResize
          disableMultipleRowSelection
          getRowId={(row) => row.transactionId}
          hideFooterPagination
          hideFooterSelectedRowCount
          initialState={{
            sorting: {
              sortModel: [{ field: 'createdAt', sort: 'asc' }],
            },
          }}
          isRowSelectable={(params) => params.row.status === 'ok' && params.row.type === 'payment' && total > 0}
          onRowSelectionModelChange={setSelection}
          rows={transactions}
          rowSelectionModel={selection}
          slots={{
            footer: RefundFooter,
            noRowsOverlay: NullComponent,
          }}
          slotProps={{
            footer: {
              canHaveHandlingCosts: canHaveHandlingCosts && !excessOnly,
              handlingCost: excessOnly ? 0 : handlingCost,
              onHandlingCostChange: handleCostChange,
              refundBase,
              refundTotal,
              total,
            },
          }}
        ></StyledDataGrid>
        {selectedTransaction ? (
          <DialogContentText component="div" sx={{ mt: 1 }}>
            <strong>
              {payer
                ? t('registration.refundDialog.payer', { payer })
                : t('registration.refundDialog.payerNotRecorded')}
            </strong>
            <div>{t('registration.refundDialog.refundTarget')}</div>
            {currentPayer && currentPayer !== payer ? (
              <div>{t('registration.refundDialog.payerNow', { payer: currentPayer })}</div>
            ) : null}
          </DialogContentText>
        ) : null}
        <DialogContentText
          sx={{
            display: selectedTransactions.length ? undefined : 'none',
            my: 1,
          }}
        >
          {t(refundTextKey(excessOnly, canHaveHandlingCosts))}
        </DialogContentText>
        {/* The notes belong to a row on the list, and a payment charged twice is on none (KOE-1693). */}
        {isDuplicatePayment(registration) ? null : (
          <TextField
            label={t('registration.internalNotes')}
            multiline
            name="internalNotes"
            onChange={handleNotesChange}
            rows={2}
            sx={{ mt: 1, width: '100%' }}
            value={internalNotes}
          />
        )}
      </DialogContent>
      <DialogActions>
        <Button variant="contained" onClick={handleRefund} disabled={refundTotal <= 0 || handlingCost < 0}>
          {t('refund')}
        </Button>
        <Button variant="outlined" onClick={handleClose}>
          {t('cancel')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
