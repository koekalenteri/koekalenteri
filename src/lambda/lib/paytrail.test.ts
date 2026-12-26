import type { PaymentCustomer, PaytrailCallbackParams, PaytrailConfig } from '../types/paytrail'
import { createHmac } from 'node:crypto'
import paymentCreateResponse from '../../api/__mocks__/paymentCreate.response.json'
import { loggedLines } from '../test-utils/logs'
import {
  calculateHmac,
  createPaymentCallbackUrls,
  createPaymentRedirectUrls,
  createRefundCallbackUrls,
  PaytrailClient,
  PaytrailError,
} from './paytrail'

const config: PaytrailConfig = { PAYTRAIL_MERCHANT_ID: '375917', PAYTRAIL_SECRET: 'SAIPPUAKAUPPIAS' }
const loadConfig = vi.fn(async () => config)

const originalFetch = global.fetch
global.fetch = vi.fn<typeof fetch>()
const mockFetch = vi.mocked(fetch)
/** The doubles here are partial Responses: the client reads only ok, status, json and text. */
const respondOnce = (response: Partial<Response>) => mockFetch.mockResolvedValueOnce(response as Response)

const customer: PaymentCustomer = { email: 'payer@example.com.local' }
const payment = {
  amount: 4500,
  apiHost: 'api.example.com',
  customer,
  items: [
    {
      merchant: 'submerchant-1',
      productCode: 'event-1',
      reference: 'registration-1',
      stamp: 'item-stamp-1',
      unitPrice: 4500,
      units: 1,
      vatPercentage: 0,
    },
  ],
  language: 'FI' as const,
  origin: 'https://example.com',
  reference: 'event-1:registration-1',
  stamp: 'stamp-1',
}

const requestInit = () => mockFetch.mock.calls[0][1] as RequestInit
const requestHeaders = () => requestInit().headers as Record<string, string>

describe('paytrail', () => {
  let client: PaytrailClient

  beforeAll(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterAll(() => {
    global.fetch = originalFetch
    vi.restoreAllMocks()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    client = new PaytrailClient(loadConfig, { nonce: () => 'nonce-1', now: () => '2026-09-08T10:00:00+03:00' })
  })

  it('createPaymentCallbackUrls', () => {
    expect(createPaymentCallbackUrls('some-host')).toEqual({
      cancel: 'https://some-host/payment/cancel',
      success: 'https://some-host/payment/success',
    })
  })

  it('createPaymentRedirectUrls', () => {
    expect(createPaymentRedirectUrls('https://some-origin')).toEqual({
      cancel: 'https://some-origin/p/cancel',
      success: 'https://some-origin/p/success',
    })
  })

  it('createRefundCallbackUrls', () => {
    expect(createRefundCallbackUrls('some-host')).toEqual({
      cancel: 'https://some-host/refund/cancel',
      success: 'https://some-host/refund/success',
    })
  })

  describe('createPayment', () => {
    it('posts a signed request built from the injected config, clock and nonce', async () => {
      respondOnce({ json: async () => ({ transactionId: 'tx-1' }), ok: true, status: 201 })

      const result = await client.createPayment(payment)

      expect(result).toEqual({ transactionId: 'tx-1' })
      expect(mockFetch).toHaveBeenCalledWith('https://services.paytrail.com/payments', expect.any(Object))

      const headers = requestHeaders()
      expect(headers).toMatchObject({
        'checkout-account': '375917',
        'checkout-algorithm': 'sha256',
        'checkout-method': 'POST',
        'checkout-nonce': 'nonce-1',
        'checkout-timestamp': '2026-09-08T10:00:00+03:00',
        'content-type': 'application/json; charset=utf-8',
        'platform-name': 'koekalenteri.snj.fi',
      })
      expect(requestInit().method).toBe('POST')
    })

    it('signs the checkout headers and the exact body it sends', async () => {
      respondOnce({ json: async () => ({}), ok: true, status: 201 })

      await client.createPayment(payment)

      const headers = requestHeaders()
      const signed = Object.fromEntries(Object.entries(headers).filter(([key]) => key.startsWith('checkout-')))
      const body = JSON.parse(requestInit().body as string)

      expect(headers.signature).toBe(calculateHmac(config.PAYTRAIL_SECRET, signed, body))
    })

    it('sends the callback and redirect urls for the given host and origin', async () => {
      respondOnce({ json: async () => ({}), ok: true, status: 201 })

      await client.createPayment(payment)

      expect(JSON.parse(requestInit().body as string)).toMatchObject({
        amount: 4500,
        callbackUrls: {
          cancel: 'https://api.example.com/payment/cancel',
          success: 'https://api.example.com/payment/success',
        },
        currency: 'EUR',
        redirectUrls: {
          cancel: 'https://example.com/p/cancel',
          success: 'https://example.com/p/success',
        },
      })
    })

    it('loads the config once and reuses it', async () => {
      respondOnce({ json: async () => ({}), ok: true, status: 201 })
      respondOnce({ json: async () => ({}), ok: true, status: 201 })

      await client.createPayment(payment)
      await client.createPayment(payment)

      expect(loadConfig).toHaveBeenCalledTimes(1)
    })
  })

  describe('getPayment', () => {
    it('sends the transaction id in the path and in the signed headers', async () => {
      respondOnce({ json: async () => ({ status: 'ok' }), ok: true, status: 200 })

      const result = await client.getPayment('tx-1')

      expect(result).toEqual({ status: 'ok' })
      expect(mockFetch).toHaveBeenCalledWith('https://services.paytrail.com/payments/tx-1', expect.any(Object))
      expect(requestHeaders()['checkout-transaction-id']).toBe('tx-1')
      expect(requestInit().method).toBe('GET')
    })

    it('sends the request to PAYTRAIL_API_ENDPOINT when it is set', async () => {
      vi.stubEnv('PAYTRAIL_API_ENDPOINT', 'http://127.0.0.1:9000/paytrail')
      respondOnce({ json: async () => ({ status: 'ok' }), ok: true, status: 200 })

      await client.getPayment('tx-1')

      expect(mockFetch).toHaveBeenCalledWith('http://127.0.0.1:9000/paytrail/payments/tx-1', expect.any(Object))
    })
  })

  describe('refundPayment', () => {
    it('posts the refund to the transaction and signs it', async () => {
      respondOnce({ json: async () => ({ status: 'ok' }), ok: true, status: 201 })

      await client.refundPayment('api.example.com', 'tx-1', 'ref-1', 'stamp-2', undefined, 4500, 'payer@example.com')

      expect(mockFetch).toHaveBeenCalledWith('https://services.paytrail.com/payments/tx-1/refund', expect.any(Object))
      expect(JSON.parse(requestInit().body as string)).toEqual({
        amount: 4500,
        callbackUrls: {
          cancel: 'https://api.example.com/refund/cancel',
          success: 'https://api.example.com/refund/success',
        },
        email: 'payer@example.com',
        refundReference: 'ref-1',
        refundStamp: 'stamp-2',
      })
    })
  })

  describe('errors', () => {
    it('throws PaytrailError with the status and the body Paytrail sent', async () => {
      respondOnce({ ok: false, status: 400, text: async () => '{"message":"Invalid stamp"}' })

      const error = await client.createPayment(payment).catch((thrown: unknown) => thrown)

      expect(error).toBeInstanceOf(PaytrailError)
      expect(error).toMatchObject({ error: '{"message":"Invalid stamp"}', status: 400 })
    })

    // The request carries the payer's name, email and phone, and the answer may quote them.
    it('logs the size of a refusal, not its text', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const refusal = '{"message":"customer.phone +358401110003 is not valid"}'
      respondOnce({ ok: false, status: 400, text: async () => refusal })

      await expect(client.createPayment(payment)).rejects.toMatchObject({ error: refusal })

      expect(loggedLines(errorSpy)).toEqual([
        { bytes: refusal.length, level: 'error', message: 'Paytrail request was not ok', method: 'POST', status: 400 },
      ])
    })

    it('names the transaction of a refusal, and leaves the text out of the error message', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      respondOnce({ ok: false, status: 404, text: async () => 'refused' })

      await expect(client.getPayment('transaction-1')).rejects.toMatchObject({
        error: 'refused',
        message: 'Paytrail request failed with 404',
      })

      expect(loggedLines(errorSpy)).toEqual([expect.objectContaining({ bytes: 7, transactionId: 'transaction-1' })])
    })

    it('throws PaytrailError 500 when the request never got through', async () => {
      mockFetch.mockRejectedValueOnce(new Error('Network error'))

      await expect(client.createPayment(payment)).rejects.toMatchObject({ error: 'Network error', status: 500 })
    })

    // A 200 whose body will not parse is reported as "no payment" rather than as a failure: the
    // callers that ask Paytrail for a status treat a missing answer as "nothing to update", and a
    // throw there would fail a whole refresh sweep over one bad response.
    it('returns nothing when a successful response body cannot be read', async () => {
      respondOnce({
        json: async () => {
          throw new Error('Unexpected token')
        },
        ok: true,
        status: 200,
        text: async () => '',
      })

      await expect(client.getPayment('tx-1')).resolves.toBeUndefined()
    })
  })

  describe('verifyCallbackSignature', () => {
    const params: Partial<PaytrailCallbackParams> = {
      'checkout-account': '375917',
      'checkout-algorithm': 'sha256',
      'checkout-amount': '4500',
      'checkout-stamp': 'stamp-1',
      'checkout-status': 'ok',
      'checkout-transaction-id': 'tx-1',
    }

    it('accepts a signature Paytrail could have produced', async () => {
      const signature = calculateHmac(config.PAYTRAIL_SECRET, params)

      await expect(client.verifyCallbackSignature({ ...params, signature })).resolves.toBe(true)
    })

    it('rejects a signature over different params', async () => {
      const signature = calculateHmac(config.PAYTRAIL_SECRET, { ...params, 'checkout-amount': '1' })

      await expect(client.verifyCallbackSignature({ ...params, signature })).resolves.toBe(false)
    })

    it('rejects a signature of the wrong length instead of throwing', async () => {
      await expect(client.verifyCallbackSignature({ ...params, signature: 'short' })).resolves.toBe(false)
    })
  })

  describe('calculateHmac', () => {
    it('signs an object body as the JSON it is sent as, and a string body as it is', () => {
      const params = { 'checkout-account': '375917' }
      const body = { amount: 4500 }

      expect(calculateHmac('secret', params, JSON.stringify(body))).toBe(calculateHmac('secret', params, body))
      expect(calculateHmac('secret', params, '{ "amount": 4500 }')).not.toBe(calculateHmac('secret', params, body))
    })
  })

  describe('verifySignedBody (KOE-1527)', () => {
    // Paytrail's own public test accounts, and two bodies it posted signed with them.
    const shopInShop: PaytrailConfig = { PAYTRAIL_MERCHANT_ID: '695861', PAYTRAIL_SECRET: 'MONISAIPPUAKAUPPIAS' }
    const signature = '0ed317ebfe95b33b2c200b134087eec71a332feaa604138ce29a75c1dc443da7'
    const headers = {
      'checkout-account': '375917',
      'checkout-algorithm': 'sha256',
      'checkout-method': 'POST',
      'content-type': 'application/json; charset=utf-8',
      signature,
    }
    /** The headers as Paytrail would sign them with `changes`, by Node's own HMAC. */
    const signedHeaders = (body: string, changes: Partial<typeof headers>, digest = 'sha256') => {
      const changed = { ...headers, ...changes }
      const payload = [
        `checkout-account:${changed['checkout-account']}`,
        `checkout-algorithm:${changed['checkout-algorithm']}`,
        `checkout-method:${changed['checkout-method']}`,
        body,
      ].join('\n')
      return { ...changed, signature: createHmac(digest, config.PAYTRAIL_SECRET).update(payload).digest('hex') }
    }

    it.each([
      ['the normal account', config, signature],
      ['the shop-in-shop account', shopInShop, '59775a142f3c48483895aea41d0ccafafdc341a541008ae55cb9659a7e7a8575'],
    ])('accepts a body Paytrail posted for %s', async (_name, account, posted) => {
      const receiver = new PaytrailClient(async () => account)
      const received = { ...headers, 'checkout-account': account.PAYTRAIL_MERCHANT_ID, signature: posted }

      await expect(receiver.verifySignedBody(received, '[]')).resolves.toBe(true)
    })

    it('checks the body as it came, not what it means', async () => {
      await expect(client.verifySignedBody(headers, '[ ]')).resolves.toBe(false)
    })

    it('reads the header names in any case', async () => {
      const received = Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [name.replaceAll(/\b[a-z]/g, (c) => c.toUpperCase()), value])
      )

      expect(received).toHaveProperty('Checkout-Account')
      await expect(client.verifySignedBody(received, '[]')).resolves.toBe(true)
    })

    it('accepts sha512', async () => {
      const received = signedHeaders('[{"a":"ä"}]', { 'checkout-algorithm': 'sha512' }, 'sha512')

      await expect(client.verifySignedBody(received, '[{"a":"ä"}]')).resolves.toBe(true)
    })

    it.each([
      ['another account', { 'checkout-account': '695861' }, 'sha256'],
      ['another method', { 'checkout-method': 'GET' }, 'sha256'],
      ['an algorithm Paytrail does not sign with', { 'checkout-algorithm': 'md5' }, 'md5'],
    ])('refuses %s, though the signature is right', async (_name, changes, digest) => {
      await expect(client.verifySignedBody(signedHeaders('[]', changes, digest), '[]')).resolves.toBe(false)
    })

    it.each([
      ['no signature', { signature: undefined }],
      ['a signature of another length', { signature: 'short' }],
      ['a header added to the signed ones', { 'checkout-extra': '1' }],
    ])('refuses %s', async (_name, changes) => {
      await expect(client.verifySignedBody({ ...headers, ...changes }, '[]')).resolves.toBe(false)
    })

    // The payer's browser gets these parameters signed by the same secret. Split into headers and a body
    // they still verify, so whoever reads a body has to hold it to the JSON it expects.
    it('cannot tell signed parameters split into headers and a body from a body', async () => {
      const signed = Object.fromEntries(
        paymentCreateResponse.providers[0].parameters.map(({ name, value }) => [name, value])
      )
      const isHeader = (name: string) =>
        ['checkout-account', 'checkout-algorithm', 'checkout-method', 'signature'].includes(name)
      const entries = Object.entries(signed)
      const body = entries
        .filter(([name]) => name.startsWith('checkout-') && !isHeader(name))
        .map(([name, value]) => `${name}:${value}\n`)
        .sort((a, b) => a.localeCompare(b))
        .join('')
      const receiver = new PaytrailClient(async () => shopInShop)
      const received = Object.fromEntries(entries.filter(([name]) => isHeader(name)))

      await expect(receiver.verifySignedBody(received, body)).resolves.toBe(true)
      expect(() => JSON.parse(body)).toThrow(SyntaxError)
    })
  })
})
