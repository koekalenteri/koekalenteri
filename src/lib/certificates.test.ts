import type { DayKey } from '../types'
import type { CertificateRow } from './certificates'
import { certificateChange, certificateOf, certificateWarnings } from './certificates'

const nowt = { eventType: 'NOWT' }
const nomeA = { eventType: 'NOME-A' }
const saturday: DayKey = '2026-09-12'
const sunday: DayKey = '2026-09-13'

const dog = (
  id: string,
  { date = saturday, ...registration }: Partial<CertificateRow['registration']> & { date?: DayKey } = {},
  row: Omit<CertificateRow, 'registration'> = {}
): CertificateRow => ({
  registration: { class: 'VOI', eventType: 'NOWT', group: { date, key: `day-${id}`, number: 1 }, id, ...registration },
  ...row,
})
const others = (count: number, registration: Parameters<typeof dog>[1] = {}, prefix = 'other') =>
  Array.from({ length: count }, (_, index) => dog(`${prefix}-${index}`, registration))

describe('certificateOf', () => {
  it.each([
    [{ cert: true }, 'cert'],
    [{ resCert: true }, 'resCert'],
    [{ cert: false }, undefined],
    [{}, undefined],
    [undefined, undefined],
  ])('reads %o as %s', (stored, certificate) => {
    expect(certificateOf(stored)).toBe(certificate)
  })
})

describe('certificateChange (KOE-1704)', () => {
  it.each([
    ['clears', undefined, { cert: true }, { cert: false, resCert: false }],
    ['switches to the reserve certificate', 'resCert', { cert: true }, { cert: false, resCert: true }],
    ['switches to the certificate', 'cert', { resCert: true }, { cert: true, resCert: false }],
    ['sets the first one', 'cert', undefined, { cert: true, resCert: false }],
  ] as const)('%s with both fields named', (_name, certificate, stored, sent) => {
    expect(certificateChange(certificate, stored)).toEqual(sent)
  })

  it('sends nothing of an unchanged one', () => {
    expect(certificateChange('cert', { cert: true })).toEqual({})
    expect(certificateChange(undefined, undefined)).toEqual({})
  })
})

describe('certificateWarnings (§3.4, §5.4.1)', () => {
  const winner = dog('winner', {}, { certificate: 'cert', resultCode: '1' })

  it('has nothing to say of the winner and the second of six dogs', () => {
    const second = dog('second', {}, { certificate: 'resCert', resultCode: '1' })
    expect(certificateWarnings([winner, second, ...others(4)], nowt)).toEqual(new Map())
  })

  describe('the placement of a NOWT day', () => {
    const placed = (certificate: 'cert' | 'resCert', placement?: number, id = 'dog') =>
      dog(id, {}, { certificate, placement, resultCode: '1' })
    const winners = (count: number) =>
      Array.from({ length: count }, (_, index) => dog(`winner-${index}`, {}, { placement: 1, resultCode: '1' }))

    it.each([
      ['cert', 1, false],
      ['cert', 2, true],
      ['resCert', 1, true],
      ['resCert', 2, false],
      ['resCert', 3, true],
      ['cert', undefined, false],
    ] as const)('asks to check %s on place %s: %s', (certificate, placement, asked) => {
      expect(certificateWarnings([placed(certificate, placement), ...others(5)], nowt)).toEqual(
        new Map(asked ? [['dog', ['otherPlacement']]] : [])
      )
    })

    it('leaves the second of two dogs tied for the win to the judges', () => {
      expect(certificateWarnings([placed('resCert', 1), ...winners(1), ...others(4)], nowt)).toEqual(new Map())
    })

    it('names only the prize of a dog without a first prize', () => {
      const second = dog('dog', {}, { certificate: 'cert', placement: 2, resultCode: '2' })
      expect(certificateWarnings([second, ...others(5)], nowt)).toEqual(new Map([['dog', ['noFirstPrize']]]))
    })

    it("does not go by a day's rank in a championship", () => {
      const event = { eventType: 'NOWT SM' }
      const third = dog('dog', event, { certificate: 'cert', placement: 3, resultCode: '1' })
      expect(certificateWarnings([third, ...others(5, event)], event)).toEqual(new Map())
    })
  })

  it.each(['2', '0', '-', undefined] as const)('asks to check either certificate on the result %s', (resultCode) => {
    for (const certificate of ['cert', 'resCert'] as const) {
      const rows = [dog('one', {}, { certificate, resultCode }), ...others(5)]
      expect(certificateWarnings(rows, nowt)).toEqual(new Map([['one', ['noFirstPrize']]]))
    }
  })

  it('asks to check a class of five, where a cancelled dog and a reserve are no participants', () => {
    const absent = [dog('gone', { cancelled: true }), dog('reserve', { group: { key: 'reserve', number: 1 } })]
    expect(certificateWarnings([winner, ...others(4), ...absent], nowt)).toEqual(new Map([['winner', ['tooFewDogs']]]))
  })

  it("does not count another class's dogs", () => {
    expect(certificateWarnings([winner, ...others(4), ...others(3, { class: 'AVO' }, 'avo')], nowt)).toEqual(
      new Map([['winner', ['tooFewDogs']]])
    )
  })

  it('names both dogs that have the same certificate', () => {
    const rows = [winner, dog('twin', {}, { certificate: 'cert', resultCode: '1' }), ...others(4)]
    expect(certificateWarnings(rows, nowt)).toEqual(
      new Map([
        ['winner', ['sameCertificate']],
        ['twin', ['sameCertificate']],
      ])
    )
  })

  it('takes each day of a NOWT class as its own', () => {
    const other = dog('sunday', { date: sunday }, { certificate: 'cert', resultCode: '1' })
    const rows = [winner, ...others(5), other, ...others(4, { date: sunday }, 'sunday')]
    expect(certificateWarnings(rows, nowt)).toEqual(new Map([['sunday', ['tooFewDogs']]]))
  })

  it("takes the day from the drawn placement, as the class's ranks do", () => {
    const drawn = { date: sunday, startGroup: { date: saturday, key: 'drawn', number: 9 } }
    expect(certificateWarnings([winner, ...others(4), dog('drawn', drawn)], nowt)).toEqual(new Map())
  })

  it.each([
    ['NOME-A', undefined],
    ['NOWT SM', 'VOI'],
  ] as const)('takes a two-day %s as one trial', (eventType, eventClass) => {
    const of = { class: eventClass, eventType }
    const first = dog('first', of, { certificate: 'cert', resultCode: '1' })
    const rows = [first, ...others(2, of), ...others(3, { ...of, date: sunday }, 'sunday')]
    expect(certificateWarnings(rows, { eventType })).toEqual(new Map())

    const second = dog('second', { ...of, date: sunday }, { certificate: 'cert', resultCode: '1' })
    expect(certificateWarnings([...rows, second], { eventType }).get('first')).toEqual(['sameCertificate'])
  })

  it('collects every reason of one dog', () => {
    const registration = { class: undefined, eventType: 'NOME-A' }
    const rows = ['a', 'b'].map((id) => dog(id, registration, { certificate: 'cert', resultCode: '2' }))
    expect(certificateWarnings(rows, nomeA).get('a')).toEqual(['noFirstPrize', 'tooFewDogs', 'sameCertificate'])
  })

  it('has no rule for a class that awards none', () => {
    expect(certificateWarnings([dog('alo', { class: 'ALO' }, { certificate: 'cert' })], nowt)).toEqual(new Map())
  })
})
