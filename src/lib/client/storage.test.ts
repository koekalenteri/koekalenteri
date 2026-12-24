import {
  forgetPaymentEditToken,
  getStorageKeysStartingWith,
  keepPaymentEditToken,
  languageStorageKey,
  readPaymentEditToken,
  readStoredLanguage,
} from './storage'

describe('storageCleaners', () => {
  beforeAll(() => {
    localStorage.clear()
    localStorage.setItem('a1', '')
    localStorage.setItem('a2', '')
    localStorage.setItem('b1', '')
    localStorage.setItem('b2', '')
    localStorage.setItem('c1', '')
  })
  afterAll(() => {
    localStorage.clear()
  })

  describe('getStorageKeysStartingWith', () => {
    it('returns keys with starting with any of the prefixes', () => {
      expect(getStorageKeysStartingWith(['a', 'c'])).toEqual(['a1', 'a2', 'c1'])
      expect(getStorageKeysStartingWith(['b'])).toEqual(['b1', 'b2'])
      expect(getStorageKeysStartingWith(['d'])).toEqual([])
    })
  })
})

describe('readStoredLanguage', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it.each([
    { expected: 'en', name: 'English', stored: JSON.stringify('en') },
    { expected: 'fi', name: 'Finnish', stored: JSON.stringify('fi') },
    { expected: 'fi', name: 'an unknown language', stored: JSON.stringify('sv') },
    { expected: 'fi', name: 'unreadable JSON', stored: '{' },
  ])('reads $name as $expected', ({ expected, stored }) => {
    localStorage.setItem(languageStorageKey, stored)

    expect(readStoredLanguage()).toBe(expected)
  })

  it('reads nothing stored as Finnish', () => {
    expect(readStoredLanguage()).toBe('fi')
  })

  it('falls back to Finnish when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })

    expect(readStoredLanguage()).toBe('fi')
  })
})

describe('the edit token kept over a payment', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })

  it('is read back for the same event and registration only', () => {
    keepPaymentEditToken('event-1', 'registration-1', 'edit-token')

    expect(readPaymentEditToken('event-1', 'registration-1')).toBe('edit-token')
    expect(readPaymentEditToken('event-2', 'registration-1')).toBeUndefined()
    expect(readPaymentEditToken('event-1', 'registration-2')).toBeUndefined()
  })

  it('is gone once forgotten, and the others stay', () => {
    keepPaymentEditToken('event-1', 'registration-1', 'edit-token')
    keepPaymentEditToken('event-1', 'registration-2', 'other-token')

    forgetPaymentEditToken('event-1', 'registration-1')

    expect(readPaymentEditToken('event-1', 'registration-1')).toBeUndefined()
    expect(readPaymentEditToken('event-1', 'registration-2')).toBe('other-token')
  })

  it('is left out when the session storage throws', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.stubGlobal('sessionStorage', { getItem: blocked, removeItem: blocked, setItem: blocked })

    expect(() => keepPaymentEditToken('event-1', 'registration-1', 'edit-token')).not.toThrow()
    expect(readPaymentEditToken('event-1', 'registration-1')).toBeUndefined()
    expect(() => forgetPaymentEditToken('event-1', 'registration-1')).not.toThrow()
  })
})
