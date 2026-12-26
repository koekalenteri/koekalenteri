import i18next from 'i18next'
import { APIError } from '@/api/http'
import { settlementFailureText } from './settlementFailure'

describe('settlementFailureText (KOE-1527)', () => {
  const fi = i18next.getFixedT('fi')
  const TOO_MANY = 'Paytrailiin on lähetetty liian monta pyyntöä.'

  it.each([
    ['no time told', {}, 'Yritä hetken kuluttua uudelleen.'],
    ['a refusal without a body to read', 'Too Many Requests', 'Yritä hetken kuluttua uudelleen.'],
    ['0 s', { retryAfter: 0 }, 'Yritä hetken kuluttua uudelleen.'],
    ['29.5 s', { retryAfter: 29.5 }, 'Yritä uudelleen 30 sekunnin kuluttua.'],
    ['60 s', { retryAfter: 60 }, 'Yritä uudelleen 1 minuutin kuluttua.'],
    ['61 s', { retryAfter: 61 }, 'Yritä uudelleen 2 minuutin kuluttua.'],
  ])('tells how long to wait after too many requests: %s', (_name, body, expected) => {
    const error = new APIError(new Response(null, { status: 429 }), body)

    expect(settlementFailureText(error, 'muu syy', fi)).toBe(`${TOO_MANY} ${expected}`)
  })
})
