import type {
  CreatePaymentResponse,
  GetPaymentResponse,
  PaymentItem,
  RefundItem,
  RefundPaymentResponse,
} from '../../types'
import type {
  CallbackUrl,
  CreatePaymentRequest,
  PaymentCustomer,
  PaytrailCallbackParams,
  PaytrailConfig,
  PaytrailHeaders,
  PaytrailSettlement,
  RefundRequest,
  SettlementReportRequest,
} from '../types/paytrail'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { nanoid } from 'nanoid'
import { currentFinnishTime } from '../../i18n/dates'
import { keysOf } from '../../lib/typeGuards'
import { logger } from './log'
import { getPaytrailConfig } from './secrets'

/**
 * The browser tests point this at a local fake (KOE-396); everywhere else it is Paytrail. Read per
 * request rather than at import, so the address a test sets is the one used.
 */
const paytrailApiEndpoint = () => process.env.PAYTRAIL_API_ENDPOINT ?? 'https://services.paytrail.com'

const HMAC_KEY_PREFIX = 'checkout-'

/**
 * What is asked of each payment of a settlement: what tells which of ours it is, what the sums need and
 * the payer's name. Paytrail's other fields hold the payer's address, which nothing here needs.
 * Paytrail documents `refunditems` for the report of a period only, but takes it here too.
 */
const SETTLEMENT_REPORT_FIELDS = [
  'transactionId',
  'stamp',
  'amount',
  'status',
  'payerName',
  'originalTradeReference',
  'refunditems',
  'paymentMethodFee',
  'paymentMethodCommission',
  'shopInShopCommission',
  'shopInShopCommissionVatAmount',
  'settlementId',
] as const

/**
 * All API responses are signed the same way, allowing merchant to verify response validity.
 * In addition, the responses contain request-id header. Saving or logging the value of this header is recommended.
 *
 * The signature is transmitted in the signature HTTP header.
 * Signature payload consists of the following fields separated with a line feed (\n).
 * Carriage returns (\r) are not supported.
 *
 * - All checkout- headers in alphabetical order. The header keys must be in lowercase. Each header key and value are separated with :
 * HTTP body in exactly the same format as it will be sent, or empty string if no body
 *
 * A string body is signed as it is: what Paytrail sent is checked as it came. An object is signed as the
 * JSON it is sent as.
 */
export const calculateHmac = (
  // Request headers on the way out, callback parameters on the way in: both are checkout- key/value
  // pairs, and Paytrail signs them the same way.
  secret: string,
  params: Record<string, string | undefined>,
  body?: object | string,
  algorithm: PaytrailHeaders['checkout-algorithm'] = 'sha256'
): string => {
  const signedBody = typeof body === 'object' ? JSON.stringify(body) : body

  const hmacPayload = keysOf(params)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => [key, params[key]].join(':'))
    .concat(signedBody ?? '')
    .join('\n')

  return createHmac(algorithm, secret).update(hmacPayload).digest('hex')
}

const isSignatureAlgorithm = (value: string | undefined): value is PaytrailHeaders['checkout-algorithm'] =>
  value === 'sha256' || value === 'sha512'

/** The parameters Paytrail signs, among all that came. */
const signedParamsOf = (params: Record<string, string | undefined>) =>
  Object.fromEntries(Object.entries(params).filter(([key]) => key.startsWith(HMAC_KEY_PREFIX)))

/** The length is checked first because timingSafeEqual throws on differing lengths. */
const isSameSignature = (expected: string, received: string | undefined): boolean => {
  const hmac = Buffer.from(expected)
  const signature = Buffer.from(received ?? '')

  return hmac.length === signature.length && timingSafeEqual(hmac, signature)
}

export class PaytrailError extends Error {
  status: number
  error: string | undefined
  /** On a 429, the seconds Paytrail asks to wait, when it says. Requests sent before count as well. */
  retryAfter?: number

  constructor(status: number, error: string | undefined, retryAfter?: number) {
    // The message goes to the log when nobody answers the error; Paytrail's text stays in `error`.
    super(`Paytrail request failed with ${status}`)
    this.status = status
    this.error = error
    this.retryAfter = retryAfter
  }
}

const retryAfterOf = (res: Response): number | undefined => {
  const seconds = res.status === 429 ? res.headers.get('retry-after') : null
  return seconds && /^\d+$/.test(seconds) ? Number(seconds) : undefined
}

const createCallbackUrls = (baseUrl: string): CallbackUrl => ({
  cancel: `${baseUrl}/cancel`,
  success: `${baseUrl}/success`,
})

/** Where the payer returns. Carries no edit token: PaymentVerify gives it to the client for a limited time (KOE-1625). */
export const createPaymentRedirectUrls = (origin: string): CallbackUrl => createCallbackUrls(`${origin}/p`)

export const createPaymentCallbackUrls = (host: string): CallbackUrl => createCallbackUrls(`https://${host}/payment`)

export const createRefundCallbackUrls = (host: string): CallbackUrl => createCallbackUrls(`https://${host}/refund`)

/** Where a settlement's report is posted. `requestId` is what ties the answer to its request. */
export const createSettlementCallbackUrl = (
  host: string,
  organizerId: string,
  settlementId: string,
  requestId: string
): string =>
  `https://${host}/payment/settlement/${[organizerId, settlementId, requestId].map(encodeURIComponent).join('/')}`

type CreatePaymentParams = {
  apiHost: string
  origin: string
  amount: number
  reference: string
  stamp: string
  items: PaymentItem[]
  customer: PaymentCustomer
  language: 'FI' | 'EN' | 'SV'
}

interface PaytrailClientOptions {
  /** ISO 8601 timestamp for `checkout-timestamp`. */
  now?: () => string
  /** Unique value for `checkout-nonce`. */
  nonce?: () => string
}

/**
 * Paytrail's Checkout API.
 *
 * Everything it needs from the outside is handed to the constructor -- the credentials, the clock
 * and the nonce source -- so nothing in here reaches for application state. That is what makes it
 * separable, and it is the point of the shape: KOE-1337.
 */
export class PaytrailClient {
  private config?: PaytrailConfig
  private readonly loadConfig: () => Promise<PaytrailConfig>
  private readonly now: () => string
  private readonly nonce: () => string

  constructor(loadConfig: () => Promise<PaytrailConfig>, { now, nonce }: PaytrailClientOptions = {}) {
    this.loadConfig = loadConfig
    this.now = now ?? (() => new Date().toISOString())
    this.nonce = nonce ?? randomUUID
  }

  private async getConfig(): Promise<PaytrailConfig> {
    this.config ??= await this.loadConfig()

    return this.config
  }

  private async request<T extends object>(
    method: 'GET' | 'POST',
    path: string,
    body: object | undefined,
    transactionId?: string
  ) {
    /**
     * All API calls need to be signed using HMAC and SHA-256 or SHA-512.
     * When a request contains a body, the body must be valid JSON and a
     * content-type header with the value application/json; charset=utf-8 must be included.
     */
    const cfg = await this.getConfig()

    const paytrailHeaders: PaytrailHeaders = {
      'checkout-account': cfg.PAYTRAIL_MERCHANT_ID,
      'checkout-algorithm': 'sha256',
      'checkout-method': method,
      'checkout-nonce': this.nonce(),
      'checkout-timestamp': this.now(),
    }

    if (transactionId) {
      paytrailHeaders['checkout-transaction-id'] = transactionId
    }

    const headers = {
      'content-type': 'application/json; charset=utf-8',
      ...paytrailHeaders,
      'platform-name': 'koekalenteri.snj.fi',
      signature: calculateHmac(cfg.PAYTRAIL_SECRET, paytrailHeaders, body),
    }

    logger.info('Paytrail request', {
      method,
      path: transactionId ? path.replace(transactionId, ':transactionId') : path,
    })

    let json: T | undefined
    let status = 500
    let error: string | undefined
    let retryAfter: number | undefined
    try {
      const res = await fetch(`${paytrailApiEndpoint()}/${path}`, {
        body: JSON.stringify(body),
        headers,
        method,
      })
      status = res.status
      retryAfter = retryAfterOf(res)
      try {
        if (res.ok) {
          json = (await res.json()) as T
        }
        if (!json) {
          error = await res.text()
          // Size only: the request carries the payer's name, email and phone, and the answer may quote them.
          logger.error('Paytrail request was not ok', {
            bytes: Buffer.byteLength(error),
            method,
            status,
            transactionId,
          })
        }
      } catch (error_) {
        logger.error('Paytrail response could not be read', { error: error_, method, status })
        if (error_ instanceof Error) error = error_.message
      }
    } catch (e: unknown) {
      logger.error('Paytrail request failed', { error: e, method })
      if (e instanceof Error) error = e.message
    }

    if (status >= 400) {
      throw new PaytrailError(status, error, retryAfter)
    }

    return json
  }

  async createPayment({
    apiHost,
    origin,
    amount,
    reference,
    stamp,
    items,
    customer,
    language,
  }: CreatePaymentParams): Promise<CreatePaymentResponse | undefined> {
    const body: CreatePaymentRequest = {
      amount,
      callbackUrls: createPaymentCallbackUrls(apiHost),
      currency: 'EUR',
      customer,
      items,
      language,
      redirectUrls: createPaymentRedirectUrls(origin),
      reference,
      stamp,
    }

    return this.request<CreatePaymentResponse>('POST', 'payments', body)
  }

  async getPayment(transactionId: string): Promise<GetPaymentResponse | undefined> {
    return this.request('GET', `payments/${transactionId}`, undefined, transactionId)
  }

  async refundPayment(
    apiHost: string,
    transactionId: string,
    refundReference: string,
    refundStamp: string,
    items: RefundItem[] | undefined,
    amount: number | undefined,
    email: PaymentCustomer['email'] | undefined = ''
  ) {
    const body: RefundRequest = {
      amount,
      callbackUrls: createRefundCallbackUrls(apiHost),
      email,
      items,
      refundReference,
      refundStamp,
    }

    return this.request<RefundPaymentResponse>('POST', `payments/${transactionId}/refund`, body, transactionId)
  }

  /** The merchant's settlements, the newest first and at most 100. PaytrailError 404 for an account Paytrail does not know. */
  async getSettlements(merchantId: number): Promise<PaytrailSettlement[]> {
    const settlements = await this.request<PaytrailSettlement[]>(
      'GET',
      `settlements?submerchant=${merchantId}`,
      undefined
    )
    // An answer that could not be read is no empty list.
    if (!settlements) throw new Error('Paytrail settlements could not be read')

    return settlements
  }

  /** Asks for the payments of one settlement. The answer says only that Paytrail took the request. */
  async requestSettlementReport(merchantId: number, settlementId: string, callbackUrl: string): Promise<void> {
    const body: SettlementReportRequest = {
      callbackUrl,
      reportFields: SETTLEMENT_REPORT_FIELDS,
      requestType: 'json',
      submerchant: merchantId,
    }

    await this.request('POST', `settlements/${encodeURIComponent(settlementId)}/payments/report`, body)
  }

  /** Whether the `signature` on a redirect or callback really came from Paytrail. */
  async verifyCallbackSignature(params: Partial<PaytrailCallbackParams>): Promise<boolean> {
    const cfg = await this.getConfig()

    return isSameSignature(calculateHmac(cfg.PAYTRAIL_SECRET, signedParamsOf(params)), params.signature)
  }

  /**
   * Whether a request with a body, posted to us, is signed by Paytrail for our own account. `rawBody` is
   * the body exactly as it came: parsed and written again it may not match.
   *
   * It does not tell that the body is one Paytrail wrote. The payer's browser gets parameters signed with
   * the same secret (`providers[].parameters` of a created payment), and some of them as headers with the
   * rest as the body verify too. The caller holds the body to the JSON it expects before acting on it.
   * Nor does a signature expire: the same request verifies again later.
   */
  async verifySignedBody(headers: Record<string, string | undefined>, rawBody: string): Promise<boolean> {
    const cfg = await this.getConfig()
    const received = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]))
    const algorithm = received['checkout-algorithm']

    if (received['checkout-account'] !== cfg.PAYTRAIL_MERCHANT_ID) return false
    if (received['checkout-method'] !== 'POST' || !isSignatureAlgorithm(algorithm)) return false

    const expected = calculateHmac(cfg.PAYTRAIL_SECRET, signedParamsOf(received), rawBody, algorithm)
    return isSameSignature(expected, received.signature)
  }
}

/**
 * The application's client. The class above is what would move into a package of its own; this line
 * is the wiring that stays behind -- the secret, and the timestamp and nonce formats this merchant
 * has always sent.
 */
export const paytrail = new PaytrailClient(getPaytrailConfig, { nonce: nanoid, now: currentFinnishTime })
