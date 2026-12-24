import type { LoaderFunctionArgs } from 'react-router'
import type { VerifyPaymentResponse } from '../types'
import type { PaymentReturn } from './registrationListPage/paymentReturn'
import { t } from 'i18next'
import { enqueueSnackbar } from 'notistack'
import { redirect } from 'react-router'
import { verifyPayment } from '../api/payment'
import { reportError } from '../lib/client/error'
import { readPaymentEditToken } from '../lib/client/storage'
import { Path } from '../routeConfig'

/** What a return without an edit token came to, for the entry's page to say. */
const getPaymentReturn = (response: VerifyPaymentResponse, checkoutStatus: string | undefined): PaymentReturn => {
  if (response.status === 'refused') return 'refused'
  if (checkoutStatus === 'ok') return 'verifying'
  return response.paymentStatus === 'fail' ? 'failed' : 'pending'
}

export const paymentResultLoader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url)
  // Only the return address of a payment started before KOE-1625 carries the token. This fallback can
  // go once no such payment can still return: a payer may finish on a provider page left open, so not
  // before a few weeks after the release that stopped writing it.
  const returnEditToken = url.searchParams.get('editToken') ?? undefined
  const keys = Array.from(url.searchParams.keys())
    .filter((key) => key.startsWith('checkout-'))
    .concat('signature')
  const params = keys.reduce<Record<string, string>>((acc, key) => {
    const value = url.searchParams.get(key)
    if (value) acc[key] = value
    return acc
  }, {})

  try {
    const response = await verifyPayment(params)

    if (response?.eventId && response.registrationId) {
      const { eventId, registrationId } = response
      const editToken = response.editToken ?? readPaymentEditToken(eventId, registrationId) ?? returnEditToken
      // A late return in a tab that did not start the payment: the entry's page says what the payment
      // came to and where the entry opens from (KOE-1625).
      if (!editToken) {
        const paymentReturn = getPaymentReturn(response, params['checkout-status'])
        return redirect(`${Path.registration({ eventId, id: registrationId })}?payment=${paymentReturn}`)
      }
      const registration = { editToken, eventId, id: registrationId }
      // The signature did not verify, so `checkout-status` is unverified too: nothing confirms a
      // payment, and nothing will, so waiting for one would leave the payer stuck (KOE-1484).
      if (response.status === 'refused') {
        enqueueSnackbar(t('registration.notifications.paymentNotConfirmed'), { variant: 'error' })
        return redirect(Path.payment(registration))
      }
      // The payment provider has already reported a successful payment. If the
      // subsequent verification has a transient error, still show the payment
      // status page instead of offering payment again.
      if (params['checkout-status'] === 'ok') {
        return redirect(`${Path.registrationOk(registration)}?payment=verifying`)
      }
      if (response.paymentStatus === 'fail') {
        enqueueSnackbar(t('registration.notifications.paymentFailed'), { variant: 'info' })
      }
      return redirect(Path.payment(registration))
    }
  } catch (e) {
    reportError(e)
  }
  return redirect(Path.home)
}
