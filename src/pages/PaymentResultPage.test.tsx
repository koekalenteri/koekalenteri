import type { LoaderFunctionArgs } from 'react-router'
import { enqueueSnackbar } from 'notistack'
import { verifyPayment } from '../api/payment'
import { keepPaymentEditToken } from '../lib/client/storage'
import { paymentResultLoader } from './PaymentResultPage'

vi.mock('../api/payment', () => ({
  verifyPayment: vi.fn(),
}))

vi.mock('../lib/client/error', () => ({
  reportError: vi.fn(),
}))

vi.mock('notistack', () => ({
  enqueueSnackbar: vi.fn(),
}))

describe('paymentResultLoader', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
  })

  it('redirects to the completed registration with the verified edit token', async () => {
    vi.mocked(verifyPayment).mockResolvedValue({
      editToken: 'edit-token',
      eventId: 'event-1',
      registrationId: 'registration-1',
      status: 'ok',
    })

    const request = new Request('https://example.test/p/success?checkout-status=ok&signature=signature')
    const args: LoaderFunctionArgs = {
      context: {},
      params: {},
      pattern: '/p/success',
      request,
      url: new URL(request.url),
    }
    const response = await paymentResultLoader(args)

    expect(response.headers.get('Location')).toBe('/r/event-1/registration-1/access/edit-token/saved?payment=verifying')
  })

  // The address of a payment started before KOE-1625.
  it('uses the edit token in the return URL when verification cannot return one', async () => {
    vi.mocked(verifyPayment).mockResolvedValue({
      eventId: 'event-1',
      registrationId: 'registration-1',
      status: 'error',
    })

    const request = new Request('https://example.test/p/cancel?checkout-status=fail&editToken=return-token')
    const args: LoaderFunctionArgs = {
      context: {},
      params: {},
      pattern: '/p/cancel',
      request,
      url: new URL(request.url),
    }
    const response = await paymentResultLoader(args)

    expect(response.headers.get('Location')).toBe('/p/event-1/registration-1/access/return-token')
  })

  it('shows payment verification after a successful callback even when verification returns an error', async () => {
    vi.mocked(verifyPayment).mockResolvedValue({
      eventId: 'event-1',
      registrationId: 'registration-1',
      status: 'error',
    })

    const request = new Request('https://example.test/p/success?checkout-status=ok&editToken=return-token')
    const args: LoaderFunctionArgs = {
      context: {},
      params: {},
      pattern: '/p/success',
      request,
      url: new URL(request.url),
    }
    const response = await paymentResultLoader(args)

    expect(response.headers.get('Location')).toBe(
      '/r/event-1/registration-1/access/return-token/saved?payment=verifying'
    )
    expect(enqueueSnackbar).not.toHaveBeenCalled()
  })

  // `checkout-status` is unverified input when the signature is refused: it says nothing (KOE-1484).
  it.each(['ok', 'fail'])(
    'offers the payment again with a notice when the return is refused and says %s',
    async (checkoutStatus) => {
      vi.mocked(verifyPayment).mockResolvedValue({
        eventId: 'event-1',
        paymentStatus: checkoutStatus === 'ok' ? 'ok' : 'fail',
        registrationId: 'registration-1',
        status: 'refused',
      })

      const request = new Request(
        `https://example.test/p/success?checkout-status=${checkoutStatus}&editToken=return-token`
      )
      const args: LoaderFunctionArgs = {
        context: {},
        params: {},
        pattern: '/p/success',
        request,
        url: new URL(request.url),
      }
      const response = await paymentResultLoader(args)

      expect(response.headers.get('Location')).toBe('/p/event-1/registration-1/access/return-token')
      expect(enqueueSnackbar).toHaveBeenCalledTimes(1)
      expect(enqueueSnackbar).toHaveBeenCalledWith(
        'Maksua ei voitu vahvistaa. Yritä maksaa uudelleen tai ota yhteyttä koesihteeriin, jos maksu on jo veloitettu.',
        { variant: 'error' }
      )
    }
  )

  describe('the edit token (KOE-1625)', () => {
    const returnTo = (url: string) => {
      const request = new Request(url)
      return paymentResultLoader({
        context: {},
        params: {},
        pattern: new URL(url).pathname,
        request,
        url: new URL(request.url),
      })
    }
    const NEW_ADDRESS = 'https://example.test/p/cancel?checkout-status=fail&signature=signature'
    const OLD_ADDRESS = `${NEW_ADDRESS}&editToken=return-token`
    const answer = { eventId: 'event-1', registrationId: 'registration-1' }

    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it.each([
      { address: OLD_ADDRESS, expected: 'verified-token', stored: 'stored-token', verified: 'verified-token' },
      { address: OLD_ADDRESS, expected: 'stored-token', stored: 'stored-token', verified: undefined },
      { address: OLD_ADDRESS, expected: 'return-token', stored: undefined, verified: undefined },
      { address: NEW_ADDRESS, expected: 'stored-token', stored: 'stored-token', verified: undefined },
    ])(
      'is $expected when verified is $verified and stored is $stored',
      async ({ address, expected, stored, verified }) => {
        if (stored) keepPaymentEditToken('event-1', 'registration-1', stored)
        vi.mocked(verifyPayment).mockResolvedValue({ ...answer, editToken: verified, status: 'error' })

        const response = await returnTo(address)

        expect(response.headers.get('Location')).toBe(`/p/event-1/registration-1/access/${expected}`)
      }
    )

    it('is the stored one after a refused return', async () => {
      keepPaymentEditToken('event-1', 'registration-1', 'stored-token')
      vi.mocked(verifyPayment).mockResolvedValue({ ...answer, status: 'refused' })

      const response = await returnTo(NEW_ADDRESS)

      expect(response.headers.get('Location')).toBe('/p/event-1/registration-1/access/stored-token')
    })

    it('is left out when none is known, or another registration has one', async () => {
      keepPaymentEditToken('event-1', 'registration-2', 'other-token')
      vi.mocked(verifyPayment).mockResolvedValue({ ...answer, status: 'refused' })

      const response = await returnTo(NEW_ADDRESS)

      expect(response.headers.get('Location')).toBe('/r/event-1/registration-1?payment=refused')
      // The page says it, so no snackbar says it too.
      expect(enqueueSnackbar).not.toHaveBeenCalled()
    })

    // The entry's page says what the payment came to when the entry does not open without a token.
    it.each([
      { paymentStatus: 'fail', status: 'error', to: '/r/event-1/registration-1?payment=failed' },
      { paymentStatus: 'pending', status: 'ok', to: '/r/event-1/registration-1?payment=pending' },
      { paymentStatus: 'delayed', status: 'ok', to: '/r/event-1/registration-1?payment=pending' },
    ] as const)(
      'goes to the entry when none is known and a $paymentStatus payment is answered $status',
      async ({ paymentStatus, status, to }) => {
        vi.mocked(verifyPayment).mockResolvedValue({ ...answer, paymentStatus, status })

        const response = await returnTo(
          `https://example.test/p/success?checkout-status=${paymentStatus}&signature=signature`
        )

        expect(response.headers.get('Location')).toBe(to)
        expect(enqueueSnackbar).not.toHaveBeenCalled()
      }
    )

    it.each(['ok', 'error'] as const)(
      'goes to the entry as verifying when none is known and an ok payment is answered %s',
      async (status) => {
        vi.mocked(verifyPayment).mockResolvedValue({ ...answer, paymentStatus: 'ok', status })

        const response = await returnTo('https://example.test/p/success?checkout-status=ok&signature=signature')

        expect(response.headers.get('Location')).toBe('/r/event-1/registration-1?payment=verifying')
      }
    )

    it.each([
      {
        paymentStatus: 'fail',
        snackbars: [['Maksu epäonnistui, ole hyvä ja yritä uudelleen', { variant: 'info' }]],
        status: 'error',
      },
      { paymentStatus: 'pending', snackbars: [], status: 'ok' },
    ] as const)(
      'offers the payment again after a $paymentStatus payment, and says only of a failed one that it failed',
      async ({ paymentStatus, snackbars, status }) => {
        vi.mocked(verifyPayment).mockResolvedValue({ ...answer, editToken: 'verified-token', paymentStatus, status })

        const response = await returnTo(
          `https://example.test/p/cancel?checkout-status=${paymentStatus}&signature=signature`
        )

        expect(response.headers.get('Location')).toBe('/p/event-1/registration-1/access/verified-token')
        expect(enqueueSnackbar).toHaveBeenCalledTimes(snackbars.length)
        for (const snackbar of snackbars) expect(enqueueSnackbar).toHaveBeenCalledWith(...snackbar)
      }
    )

    // An unconfirmed return says nothing of the payment, whatever its address claims (KOE-1484).
    it('goes to the entry as refused when none is known and a refused return says ok', async () => {
      vi.mocked(verifyPayment).mockResolvedValue({ ...answer, paymentStatus: 'ok', status: 'refused' })

      const response = await returnTo('https://example.test/p/success?checkout-status=ok&signature=signature')

      expect(response.headers.get('Location')).toBe('/r/event-1/registration-1?payment=refused')
      expect(enqueueSnackbar).not.toHaveBeenCalled()
    })

    // The payer lands on the entry's page, not the payment page, when the provider reported a payment.
    it('is the stored one after a successful return that could not be verified', async () => {
      keepPaymentEditToken('event-1', 'registration-1', 'stored-token')
      vi.mocked(verifyPayment).mockResolvedValue({ ...answer, status: 'error' })

      const response = await returnTo('https://example.test/p/success?checkout-status=ok&signature=signature')

      expect(response.headers.get('Location')).toBe(
        '/r/event-1/registration-1/access/stored-token/saved?payment=verifying'
      )
    })

    it.each(['error', 'refused'] as const)('is there again when a return answered %s is reopened', async (status) => {
      keepPaymentEditToken('event-1', 'registration-1', 'stored-token')
      vi.mocked(verifyPayment).mockResolvedValue({ ...answer, status })

      const first = await returnTo(NEW_ADDRESS)
      const second = await returnTo(NEW_ADDRESS)

      expect(first.headers.get('Location')).toBe('/p/event-1/registration-1/access/stored-token')
      expect(second.headers.get('Location')).toBe('/p/event-1/registration-1/access/stored-token')
    })

    it('is there when a successful return is reopened', async () => {
      keepPaymentEditToken('event-1', 'registration-1', 'stored-token')
      vi.mocked(verifyPayment)
        .mockResolvedValueOnce({ ...answer, editToken: 'stored-token', status: 'ok' })
        .mockResolvedValueOnce({ ...answer, status: 'error' })
      const address = 'https://example.test/p/success?checkout-status=ok&signature=signature'

      await returnTo(address)
      const second = await returnTo(address)

      expect(second.headers.get('Location')).toBe(
        '/r/event-1/registration-1/access/stored-token/saved?payment=verifying'
      )
    })

    it('is there for a second try after the verify request itself failed', async () => {
      keepPaymentEditToken('event-1', 'registration-1', 'stored-token')
      vi.mocked(verifyPayment)
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ ...answer, status: 'error' })

      const first = await returnTo(NEW_ADDRESS)
      const second = await returnTo(NEW_ADDRESS)

      expect(first.headers.get('Location')).toBe('/')
      expect(second.headers.get('Location')).toBe('/p/event-1/registration-1/access/stored-token')
    })

    it('comes from the response when the session storage throws', async () => {
      const blocked = () => {
        throw new DOMException('blocked', 'SecurityError')
      }
      vi.stubGlobal('sessionStorage', { getItem: blocked, setItem: blocked })
      vi.mocked(verifyPayment).mockResolvedValue({ ...answer, editToken: 'verified-token', status: 'error' })

      const response = await returnTo(NEW_ADDRESS)

      expect(response.headers.get('Location')).toBe('/p/event-1/registration-1/access/verified-token')
    })
  })
})
