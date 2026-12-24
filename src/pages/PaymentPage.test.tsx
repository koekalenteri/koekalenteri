import type { RouteObject } from 'react-router'
import type { CreatePaymentResponse, EventState, PublicConfirmedEvent, Registration } from '../types'
import { ThemeProvider } from '@mui/material'
import { LocalizationProvider } from '@mui/x-date-pickers'
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFns'
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import i18n from 'i18next'
import { createStore, Provider } from 'jotai'
import { Suspense } from 'react'
import { MemoryRouter, useParams } from 'react-router'
import { paymentPictureWith } from '../__mockData__/paymentPicture'
import { unpaidRegistrationWithStaticDatesAndClass } from '../__mockData__/registrations'
import mockResponse from '../api/__mocks__/paymentCreate.response.json'
import { APIError } from '../api/http'
import { createPayment } from '../api/payment'
import { getRegistration } from '../api/registration'
import theme from '../assets/Theme'
import { locales } from '../i18n'
import { languageStorageKey, readPaymentEditToken } from '../lib/client/storage'
import { Path } from '../routeConfig'
import { describeWithTranslations } from '../test-utils/language'
import { DataMemoryRouter, flushPromises } from '../test-utils/utils'
import AppSnackbarProvider from './components/AppSnackbarProvider'
import LoadingIndicator from './components/LoadingIndicator'
import { loader, Component as PaymentPage, PaymentPageWithData } from './PaymentPage'
import { createNewRegistration, languageAtom, newRegistrationAtom } from './state'

vi.mock('../api/event')
vi.mock('../api/payment')
vi.mock('../api/registration')

// The file's other tests read keys; the English ones read the app's real English (KOE-1513).
vi.mock('react-i18next', async (importOriginal) =>
  (await import('../test-utils/language')).spyOnUseTranslation(importOriginal)
)
vi.mock('react-router', async () => ({
  ...(await vi.importActual<typeof import('react-router')>('react-router')),
  useParams: vi.fn(),
}))
const mockUseParams = useParams as import('vitest').Mock
const mockCreatePayment = createPayment as import('vitest').MockedFunction<typeof createPayment>

/** What the server's picture says of a place that owes its fee of 50. */
const owing = paymentPictureWith({
  canPay: true,
  due: 50,
  paidAmount: 0,
  paidForPlace: false,
  standing: false,
  status: 'unpaid',
})

const {
  paymentStatus: _0,
  paidAt: _1,
  paidAmount: _2,
  ...unpaidRegistration
} = unpaidRegistrationWithStaticDatesAndClass
const testRegistration = { ...unpaidRegistration, payment: owing }

/** The page reads only a few event fields; minimal events convert at this one boundary. */
const asPaymentEvent = (event: Partial<Omit<PublicConfirmedEvent, 'state'>> & { state?: EventState }) =>
  ({ state: 'confirmed', ...event }) as PublicConfirmedEvent

describe('PaymentPage', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(async () => {
    vi.runOnlyPendingTimers()
    vi.clearAllMocks()
    // A test that switches the language leaves it in storage, i18next and <html lang>; the next one starts in Finnish.
    localStorage.clear()
    // The language each registration was settled in for this tab (KOE-1512).
    sessionStorage.clear()
    document.documentElement.lang = 'fi'
    await i18n.changeLanguage('fi')
  })
  afterAll(() => vi.useRealTimers())

  it('passes the edit token and request signal when creating a payment', async () => {
    mockCreatePayment.mockResolvedValueOnce({ status: 200 })
    const request = new Request('https://example.test/p/event-1/registration-1/access/edit-token')

    const result = await loader({
      params: { editToken: 'edit-token', id: 'event-1', registrationId: 'registration-1' },
      request,
    })

    await expect(result.response).resolves.toEqual({ status: 200 })
    expect(mockCreatePayment).toHaveBeenCalledWith('event-1', 'registration-1', 'edit-token', undefined, request.signal)
  })

  it('passes the stored id token too, so a logged-in payment carries the login', async () => {
    const encodeBase64Url = (value: string) => btoa(value).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
    const idToken = `header.${encodeBase64Url(JSON.stringify({ exp: Date.now() / 1000 + 3600 }))}.signature`
    localStorage.setItem('idToken', JSON.stringify(idToken))
    mockCreatePayment.mockResolvedValueOnce({ status: 200 })
    const request = new Request('https://example.test/p/event-1/registration-1/access/edit-token')

    try {
      await loader({ params: { editToken: 'edit-token', id: 'event-1', registrationId: 'registration-1' }, request })
    } finally {
      localStorage.removeItem('idToken')
    }

    expect(mockCreatePayment).toHaveBeenCalledWith('event-1', 'registration-1', 'edit-token', idToken, request.signal)
  })

  it('renders loading indicator while loader is pending', async () => {
    mockUseParams.mockImplementation(() => ({
      id: testRegistration.eventId,
      registrationId: testRegistration.id,
    }))

    const path = Path.payment(testRegistration)
    const routes: RouteObject[] = [
      {
        element: <>Registration Page</>,
        hydrateFallbackElement: <>hydrate fallback</>,
        path: Path.registration(testRegistration),
      },
      {
        element: <PaymentPage />,
        hydrateFallbackElement: <LoadingIndicator />,
        loader: async () => ({
          response: new Promise(() => {}),
        }),
        path,
      },
    ]

    render(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider>
            <Suspense fallback={<div>loading...</div>}>
              <AppSnackbarProvider>
                <DataMemoryRouter initialEntries={[path]} routes={routes} />
              </AppSnackbarProvider>
            </Suspense>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>
    )
    await flushPromises()
    expect(screen.getByRole('progressbar')).toBeInTheDocument()
  })

  it('renders properly', async () => {
    mockUseParams.mockImplementation(() => ({
      id: testRegistration.eventId,
      registrationId: testRegistration.id,
    }))

    const path = Path.payment(testRegistration)
    const routes: RouteObject[] = [
      {
        element: <>Registration Page</>,
        hydrateFallbackElement: <>hydrate fallback</>,
        path: Path.registration(testRegistration),
      },
      {
        element: <PaymentPage />,
        hydrateFallbackElement: <LoadingIndicator />,
        loader: async () => ({
          response: Promise.resolve({ response: mockResponse, status: 200 }),
        }),
        path,
      },
    ]

    render(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider>
            <Suspense fallback={<div>loading...</div>}>
              <AppSnackbarProvider>
                <DataMemoryRouter initialEntries={[path]} routes={routes} />
              </AppSnackbarProvider>
            </Suspense>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>
    )
    await flushPromises()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByText('paymentPage.choosePaymentMethod')).toBeInTheDocument()
  })

  // The loader's answer reaches the page: a Paytrail refusal is named, not left to the status (KOE-1513).
  it('names a Paytrail refusal the loader got', async () => {
    mockUseParams.mockImplementation(() => ({
      id: testRegistration.eventId,
      registrationId: testRegistration.id,
    }))

    const path = Path.payment(testRegistration)
    const routes: RouteObject[] = [
      {
        element: <PaymentPage />,
        hydrateFallbackElement: <LoadingIndicator />,
        loader: async () => ({
          response: Promise.resolve({ paytrailError: '{"message":"Rejected"}', status: 400 }),
        }),
        path,
      },
    ]

    render(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider>
            <Suspense fallback={<div>loading...</div>}>
              <AppSnackbarProvider>
                <DataMemoryRouter initialEntries={[path]} routes={routes} />
              </AppSnackbarProvider>
            </Suspense>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>
    )
    await flushPromises()

    expect(screen.getByText('paymentPage.errorPaytrail error, status')).toBeInTheDocument()
    expect(screen.queryByText('paymentPage.choosePaymentMethod')).toBeNull()
  })

  // A return in another browser knows no edit token, and the API then answers 404 (KOE-1625).
  it('says the registration was not found when it is opened without its edit token', async () => {
    mockCreatePayment.mockResolvedValueOnce({ response: undefined, status: 404 })
    vi.mocked(getRegistration).mockRejectedValueOnce(new APIError(new Response(null, { status: 404 }), ''))
    const ids = { eventId: testRegistration.eventId, id: 'registration-without-token' }
    mockUseParams.mockImplementation(() => ({ id: ids.eventId, registrationId: ids.id }))

    const path = Path.payment(ids)
    render(
      <ThemeProvider theme={theme}>
        <Provider>
          <Suspense fallback={<div>loading...</div>}>
            <DataMemoryRouter
              initialEntries={[path]}
              routes={[
                {
                  element: <PaymentPage />,
                  hydrateFallbackElement: <LoadingIndicator />,
                  loader,
                  path: 'p/:id/:registrationId',
                },
              ]}
            />
          </Suspense>
        </Provider>
      </ThemeProvider>
    )
    await flushPromises()

    expect(mockCreatePayment).toHaveBeenCalledWith(ids.eventId, ids.id, undefined, undefined, expect.any(AbortSignal))
    expect(screen.getByText('paymentPage.registrationNotFound registrationId')).toBeInTheDocument()
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  describe('PaymentPageWithData', () => {
    it('shows the page in the registration language over the stored one (KOE-1508)', async () => {
      localStorage.setItem(languageStorageKey, JSON.stringify('fi'))

      render(
        <Provider>
          <MemoryRouter>
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={null}
              registration={{ ...testRegistration, language: 'en' }}
            />
          </MemoryRouter>
        </Provider>
      )
      await flushPromises()

      expect(i18n.language).toBe('en')
      expect(localStorage.getItem(languageStorageKey)).toBe(JSON.stringify('en'))
      expect(document.documentElement.lang).toBe('en')
    })

    it('keeps the stored language for a registration without one (KOE-1508)', async () => {
      localStorage.setItem(languageStorageKey, JSON.stringify('en'))
      await i18n.changeLanguage('en')
      // A registration saved before the language field existed has no language at all.
      const registration = { ...testRegistration }
      Reflect.deleteProperty(registration, 'language')

      render(
        <Provider>
          <MemoryRouter>
            <PaymentPageWithData registrationId="test-reg-id" event={null} registration={registration} />
          </MemoryRouter>
        </Provider>
      )
      await flushPromises()

      expect(localStorage.getItem(languageStorageKey)).toBe(JSON.stringify('en'))
      expect(i18n.language).toBe('en')
    })

    it('keeps a language picked from the menu when the page is opened again in the same tab (KOE-1512)', async () => {
      localStorage.setItem(languageStorageKey, JSON.stringify('fi'))
      const store = createStore()
      const page = (
        <Provider store={store}>
          <MemoryRouter>
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={null}
              registration={{ ...testRegistration, language: 'en' }}
            />
          </MemoryRouter>
        </Provider>
      )

      const first = render(page)
      await flushPromises()
      expect(i18n.language).toBe('en')

      // The reader picks Finnish from the menu, goes back to the registration page and returns.
      act(() => store.set(languageAtom, 'fi'))
      first.unmount()
      render(page)
      await flushPromises()

      expect(i18n.language).toBe('fi')
      expect(localStorage.getItem(languageStorageKey)).toBe(JSON.stringify('fi'))
    })

    it('should show error message when event is not found', async () => {
      const { container } = render(
        <Provider>
          <MemoryRouter>
            <PaymentPageWithData registrationId="test-reg-id" event={null} registration={testRegistration} />
          </MemoryRouter>
        </Provider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('error.eventNotFound')
      expect(screen.getByRole('heading', { level: 1, name: 'paymentPage.title' })).toBeInTheDocument()
    })

    it('should show error message when registration is not found', async () => {
      const { container } = render(
        <Provider>
          <MemoryRouter>
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent({ id: 'test-id' })}
              registration={null}
            />
          </MemoryRouter>
        </Provider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('paymentPage.registrationNotFound registrationId')
      expect(screen.getByRole('heading', { level: 1, name: 'paymentPage.title' })).toBeInTheDocument()
    })

    // A response without the server's payment picture says nothing of the payment (KOE-1530).
    it('should show registration not found when the response has no payment picture', async () => {
      const { payment: _payment, ...withoutPicture } = testRegistration
      const { container } = render(
        <Provider>
          <MemoryRouter>
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent({ id: 'test-id' })}
              registration={withoutPicture}
            />
          </MemoryRouter>
        </Provider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('paymentPage.registrationNotFound registrationId')
      expect(screen.getByRole('heading', { level: 1, name: 'paymentPage.title' })).toBeInTheDocument()
    })

    it('should show payment methods when registration has payment status SUCCESS', async () => {
      const event = {
        cost: 50,
        id: 'test-id',
        paymentTime: 'registration' as const,
      }
      const registration = {
        ...testRegistration,
        paymentStatus: 'SUCCESS' as const,
        totalAmount: 50,
      }

      const routes: RouteObject[] = [
        {
          element: (
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent(event)}
              registration={registration}
              response={mockResponse as CreatePaymentResponse}
            />
          ),
          hydrateFallbackElement: <>hydrate fallback</>,
          path: '/test-path',
        },
      ]

      const { container } = render(
        <Provider>
          <DataMemoryRouter initialEntries={['/test-path']} routes={routes} />
        </Provider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('paymentPage.choosePaymentMethod')
    })

    describe('leaving for the provider (KOE-1625)', () => {
      const registration = { ...testRegistration, editToken: 'edit-token' }

      /** Presses a payment method; answers whether its form went on to the provider. */
      const choosePaymentMethod = async () => {
        render(
          <Provider>
            <MemoryRouter>
              <PaymentPageWithData
                registrationId={registration.id}
                event={asPaymentEvent({ cost: 50, id: 'test-id' })}
                registration={registration}
                response={mockResponse as CreatePaymentResponse}
              />
            </MemoryRouter>
          </Provider>
        )
        await flushPromises()
        const button = screen.getByRole('button', { name: 'Mastercard' })
        const form = button.closest('form')
        if (!form) throw new Error('the payment method has no form')

        const submit = createEvent.submit(form)
        fireEvent(form, submit)
        expect(button).toBeDisabled()
        return !submit.defaultPrevented
      }

      afterEach(() => {
        vi.unstubAllGlobals()
      })

      it('keeps the edit token for the return', async () => {
        await expect(choosePaymentMethod()).resolves.toBe(true)

        expect(readPaymentEditToken(registration.eventId, registration.id)).toBe('edit-token')
      })

      it('goes on to the provider when the session storage throws', async () => {
        const blocked = vi.fn(() => {
          throw new DOMException('blocked', 'SecurityError')
        })
        vi.stubGlobal('sessionStorage', { clear: () => {}, getItem: blocked, removeItem: blocked, setItem: blocked })

        await expect(choosePaymentMethod()).resolves.toBe(true)

        expect(blocked).toHaveBeenCalledWith(expect.stringMatching(/^paymentEditToken/), 'edit-token')
      })
    })

    it('should show error message when response.groups is not available', async () => {
      const { container } = render(
        <Provider>
          <MemoryRouter>
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent({ cost: 50, id: 'test-id' })}
              registration={testRegistration}
              response={{} as CreatePaymentResponse}
            />
          </MemoryRouter>
        </Provider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('error.somethingWentWrong')
      expect(screen.getByRole('heading', { level: 1, name: 'paymentPage.title' })).toBeInTheDocument()
    })

    it('should show waiting message when payment is after confirmation but registration not confirmed', async () => {
      const event = {
        cost: 50,
        id: 'test-id',
        paymentTime: 'confirmation' as const,
      }
      const registration = {
        ...testRegistration,
        payment: paymentPictureWith({ ...owing, canPay: false, status: 'waitingForPlace' }),
        totalAmount: 50,
      }

      const routes: RouteObject[] = [
        {
          element: (
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent(event)}
              registration={registration}
              response={undefined}
            />
          ),
          path: '/test-path',
        },
      ]

      const { container } = render(
        <ThemeProvider theme={theme}>
          <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
            <Provider>
              <DataMemoryRouter initialEntries={['/test-path']} routes={routes} />
            </Provider>
          </LocalizationProvider>
        </ThemeProvider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('paymentStatus.waitingForConfirmation')
      expect(container).toHaveTextContent('registration.toBePaid')
      // Should not show payment method selector
      expect(container).not.toHaveTextContent('paymentPage.choosePaymentMethod')
    })

    // KOE-1526 review: the notice reads the same facts as the status line.
    describe('the notice of a payment link that has nothing to collect', () => {
      const renderPage = (
        paymentTime: 'confirmation' | 'registration',
        registration: Registration,
        { responseStatus = 204, state = 'confirmed' }: { responseStatus?: number; state?: EventState } = {}
      ) =>
        render(
          <ThemeProvider theme={theme}>
            <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
              <Provider>
                <DataMemoryRouter
                  initialEntries={['/test-path']}
                  routes={[
                    {
                      element: (
                        <PaymentPageWithData
                          registrationId="test-reg-id"
                          event={asPaymentEvent({ cost: 50, id: 'test-id', paymentTime, ...{ state } })}
                          registration={registration}
                          responseStatus={responseStatus}
                        />
                      ),
                      path: '/test-path',
                    },
                  ]}
                />
              </Provider>
            </LocalizationProvider>
          </ThemeProvider>
        )

      it('says a paid place at confirmation-time payment is paid, not waiting', async () => {
        const { container } = renderPage('confirmation', {
          ...testRegistration,
          confirmed: true,
          group: { key: '2026-08-15-ap', number: 1 },
          paidAmount: 50,
          payment: paymentPictureWith({ paidAmount: 50 }),
          paymentStatus: 'SUCCESS',
        })
        await flushPromises()

        expect(container).not.toHaveTextContent('paymentStatus.waitingForConfirmation')
        expect(container).toHaveTextContent('paymentPage.alreadyPaid')
      })

      it('says a fee that went back was refunded, not paid', async () => {
        const { container } = renderPage('registration', {
          ...testRegistration,
          paidAmount: 50,
          payment: paymentPictureWith({ paidAmount: 50, refundedAmount: 50, standing: false, status: 'refunded' }),
          paymentStatus: 'SUCCESS',
          refundAmount: 50,
          refundHandlingCost: 0,
        })
        await flushPromises()

        expect(container).toHaveTextContent('paymentStatus.refunded')
        expect(container).not.toHaveTextContent('paymentPage.alreadyPaid')
      })

      // KOE-1526 review: at confirmation-time payment PaymentCreate answers 403 for a reserve before
      // it gets to its balance; the page says what the status line says.
      it('says a fee that went back to a reserve was refunded when the link is refused at confirmation-time payment', async () => {
        const { container } = renderPage(
          'confirmation',
          {
            ...testRegistration,
            paidAmount: 50,
            payment: paymentPictureWith({ paidAmount: 50, refundedAmount: 50, standing: false, status: 'refunded' }),
            paymentStatus: 'SUCCESS',
            refundAmount: 50,
            refundHandlingCost: 0,
          },
          { responseStatus: 403 }
        )
        await flushPromises()

        expect(container).toHaveTextContent('paymentStatus.refunded')
        expect(container).not.toHaveTextContent('paymentPage.error403')
      })

      it.each(['registration', 'confirmation'] as const)(
        'says nothing is charged for a cancelled trial paid at %s',
        async (paymentTime) => {
          const { container } = renderPage(
            paymentTime,
            {
              ...testRegistration,
              payment: paymentPictureWith({ ...owing, canPay: false, due: 0, status: 'notCharged' }),
            },
            { responseStatus: 404, state: 'cancelled' }
          )
          await flushPromises()

          expect(container).toHaveTextContent('paymentStatus.notCharged')
          expect(container).not.toHaveTextContent('paymentStatus.waitingForConfirmation')
        }
      )

      // PaymentCreate answers 409 to both, so only the picture tells them apart: trying again helps
      // the payment in progress and never the one charged twice (KOE-1528).
      it.each([
        ['a payment charged twice', 'DUPLICATE', 'duplicate', 'paymentStatus.duplicate', 'paymentPage.error409'],
        ['a payment in progress', 'PENDING', 'inProgress', 'paymentPage.error409', 'paymentStatus.duplicate'],
      ] as const)('tells the 409 of %s from the other', async (_case, rowStatus, status, shown, notShown) => {
        const { container } = renderPage(
          'registration',
          {
            ...testRegistration,
            payment: paymentPictureWith({ ...owing, canPay: false, status }),
            paymentStatus: rowStatus,
          },
          { responseStatus: 409 }
        )
        await flushPromises()

        expect(container).toHaveTextContent(shown)
        expect(container).not.toHaveTextContent(notShown)
      })

      it.each([
        ['duplicate', 'paymentStatus.duplicate'],
        ['refunded', 'paymentStatus.refunded'],
      ] as const)('has nothing to pay under the notice of a payment charged twice, %s', async (status, notice) => {
        const { container } = renderPage(
          'registration',
          {
            ...testRegistration,
            payment: paymentPictureWith({ canPay: false, due: 0, standing: false, status }),
            paymentStatus: 'DUPLICATE',
          },
          { responseStatus: 409 }
        )
        await flushPromises()

        expect(container).toHaveTextContent(notice)
        expect(container).toHaveTextContent(/registration\.toBePaid\s*0,00/)
      })
    })

    it('should allow payment when payment is after confirmation and registration is confirmed', async () => {
      const event = {
        cost: 50,
        id: 'test-id',
        paymentTime: 'confirmation' as const,
      }
      const registration = {
        ...testRegistration,
        totalAmount: 50,
      }

      const routes: RouteObject[] = [
        {
          element: (
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent(event)}
              registration={registration}
              response={mockResponse as CreatePaymentResponse}
            />
          ),
          path: '/test-path',
        },
      ]

      const { container } = render(
        <ThemeProvider theme={theme}>
          <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
            <Provider>
              <DataMemoryRouter initialEntries={['/test-path']} routes={routes} />
            </Provider>
          </LocalizationProvider>
        </ThemeProvider>
      )

      await flushPromises()

      expect(container).toHaveTextContent('paymentPage.choosePaymentMethod')
      expect(container).not.toHaveTextContent('paymentStatus.waitingForConfirmation')
    })

    it.each([
      [403, 'paymentPage.error403'],
      [404, 'paymentPage.error404'],
      [409, 'paymentPage.error409'],
      [410, 'paymentPage.error410'],
      [412, 'paymentPage.error412'],
      [500, 'paymentPage.error500'],
    ])('should show mapped payment error message for status %s', async (status, expectedMessage) => {
      const event = {
        cost: 50,
        id: 'test-id',
        paymentTime: 'registration' as const,
      }
      const registration = {
        ...testRegistration,
        totalAmount: 50,
      }

      const routes: RouteObject[] = [
        {
          element: (
            <PaymentPageWithData
              registrationId="test-reg-id"
              event={asPaymentEvent(event)}
              registration={registration}
              response={undefined}
              responseStatus={status}
            />
          ),
          path: '/test-path',
        },
      ]

      const { container } = render(
        <ThemeProvider theme={theme}>
          <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
            <Provider>
              <DataMemoryRouter initialEntries={['/test-path']} routes={routes} />
            </Provider>
          </LocalizationProvider>
        </ThemeProvider>
      )

      await flushPromises()

      expect(container).toHaveTextContent(expectedMessage)
      expect(container).not.toHaveTextContent('paymentPage.choosePaymentMethod')
    })

    // Paytrail's refusal in the payer's language, with Paytrail's status and words whatever they came
    // as (KOE-1513). Its status is Paytrail's, so it is not read as this API's own 500 or 404.
    describeWithTranslations('en', () => {
      it.each([
        [
          'its JSON answer',
          400,
          JSON.stringify({ message: 'Paytrail provider rejected payment', status: 'error' }),
          'Payment could not be created at Paytrail (400): Paytrail provider rejected payment',
        ],
        [
          'a plain-text answer',
          503,
          'Service Unavailable',
          'Payment could not be created at Paytrail (503): Service Unavailable',
        ],
        ['an empty answer', 500, '', 'Payment could not be created at Paytrail (500): Unknown error'],
        [
          'a status this API also answers',
          404,
          'Not Found',
          'Payment could not be created at Paytrail (404): Not Found',
        ],
      ])('names a Paytrail refusal with %s', async (_case, status, paytrailError, expected) => {
        const registration = { ...testRegistration, language: 'en' as const, totalAmount: 50 }
        const routes: RouteObject[] = [
          {
            element: (
              <PaymentPageWithData
                registrationId="test-reg-id"
                event={asPaymentEvent({ cost: 50, id: 'test-id', paymentTime: 'registration' })}
                registration={registration}
                response={undefined}
                paytrailError={paytrailError}
                responseStatus={status}
              />
            ),
            path: '/test-path',
          },
        ]

        render(
          <ThemeProvider theme={theme}>
            <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.en}>
              <Provider>
                <DataMemoryRouter initialEntries={['/test-path']} routes={routes} />
              </Provider>
            </LocalizationProvider>
          </ThemeProvider>
        )
        await flushPromises()

        expect(screen.getByText(expected)).toBeInTheDocument()
        expect(screen.queryByText(i18n.t('paymentPage.error500', { lng: 'en' }))).toBeNull()
        expect(screen.queryByText(i18n.t('paymentPage.error404', { lng: 'en' }))).toBeNull()
      })
    })

    // An old entry whose dog has another registration in the trial: a sentence of its own, since
    // waiting and trying again, as a payment in progress is told to, would never help (KOE-1695).
    describe.each([
      [
        'fi',
        'Koiralla on jo toinen ilmoittautuminen tähän kokeeseen, eikä tätä ilmoittautumista voi enää maksaa. Ota tarvittaessa yhteyttä koesihteeriin.',
      ],
      [
        'en',
        'The dog already has another registration to this trial, so this registration can no longer be paid. Please contact the trial secretary if needed.',
      ],
    ] as const)('in %s', (language, sentence) => {
      describeWithTranslations(language, () => {
        it('says the dog already has another registration on a 410', async () => {
          const routes: RouteObject[] = [
            {
              element: (
                <PaymentPageWithData
                  registrationId="test-reg-id"
                  event={asPaymentEvent({ cost: 50, id: 'test-id', paymentTime: 'registration' })}
                  registration={{ ...testRegistration, language, totalAmount: 50 }}
                  response={undefined}
                  responseStatus={410}
                />
              ),
              path: '/test-path',
            },
          ]

          render(
            <ThemeProvider theme={theme}>
              <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales[language]}>
                <Provider>
                  <DataMemoryRouter initialEntries={['/test-path']} routes={routes} />
                </Provider>
              </LocalizationProvider>
            </ThemeProvider>
          )
          await flushPromises()

          expect(screen.getByText(sentence)).toBeInTheDocument()
          expect(screen.queryByText(i18n.t('paymentPage.error409', { lng: language }))).toBeNull()
          expect(screen.queryByText(i18n.t('paymentPage.choosePaymentMethod', { lng: language }))).toBeNull()
        })
      })
    })
  })

  it('should reset registration form on mount', async () => {
    const store = createStore()
    store.set(newRegistrationAtom, testRegistration)

    mockUseParams.mockImplementation(() => ({
      id: testRegistration.eventId,
      registrationId: testRegistration.id,
    }))

    const path = Path.payment(testRegistration)
    const routes: RouteObject[] = [
      {
        element: <>Registration Page</>,
        hydrateFallbackElement: <>hydrate fallback</>,
        path: Path.registration(testRegistration),
      },
      {
        element: <PaymentPage />,
        hydrateFallbackElement: <>hydrate fallback</>,
        loader: async () => ({
          response: Promise.resolve({ response: mockResponse, status: 200 }),
        }),
        path,
      },
    ]

    render(
      <ThemeProvider theme={theme}>
        <LocalizationProvider dateAdapter={AdapterDateFns} adapterLocale={locales.fi}>
          <Provider store={store}>
            <Suspense fallback={<div>loading...</div>}>
              <AppSnackbarProvider>
                <DataMemoryRouter initialEntries={[path]} routes={routes} />
              </AppSnackbarProvider>
            </Suspense>
          </Provider>
        </LocalizationProvider>
      </ThemeProvider>
    )

    await flushPromises()

    expect(store.get(newRegistrationAtom)).toMatchObject({
      ...createNewRegistration(),
      // Stamped when the page reset the form, some faked milliseconds before this expectation is built.
      createdAt: expect.any(Date),
      creationIdempotencyKey: expect.any(String),
      modifiedAt: expect.any(Date),
    })
    expect(store.get(newRegistrationAtom)).not.toMatchObject({ eventId: testRegistration.eventId })
  })
})
