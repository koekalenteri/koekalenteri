import type { Judge } from '@/types'
import type { PartialEvent } from './types'
import { emptyEvent } from '@/__mockData__/emptyEvent'
import * as env from '@/lib/env'
import { merge } from '@/lib/utils'
import { requiredFields, VALIDATORS, validateEvent, validateEventField } from './validation'

describe('validation', () => {
  describe('VALIDATORS', () => {
    describe('classes', () => {
      it('returns false when not required', () => {
        const event: PartialEvent = { ...emptyEvent, classes: [] }
        expect(VALIDATORS.classes?.(event, false)).toBe(false)
      })

      it('returns classes when required and empty', () => {
        const event: PartialEvent = { ...emptyEvent, classes: [] }
        expect(VALIDATORS.classes?.(event, true)).toBe('classes')
      })

      it('returns false when required and has classes', () => {
        const event: PartialEvent = { ...emptyEvent, classes: [{ class: 'ALO', date: emptyEvent.startDate }] }
        expect(VALIDATORS.classes?.(event, true)).toBe(false)
      })

      it('requires at least one kp day for every NOWT class', () => {
        const event: PartialEvent = {
          ...emptyEvent,
          classes: [
            { class: 'ALO', date: emptyEvent.startDate, groups: ['kp'] },
            { class: 'ALO', date: emptyEvent.endDate, groups: [] },
            { class: 'AVO', date: emptyEvent.startDate, groups: [] },
          ],
          eventType: 'NOWT',
        }

        expect(VALIDATORS.classes?.(event, true)).toEqual({
          key: 'classesGroups',
          opts: { field: 'classes', length: 1, list: ['AVO'] },
        })
      })

      it('lists the NOWT classes without a kp day as ALO, AVO, VOI (KOE-1596)', () => {
        const event: PartialEvent = {
          ...emptyEvent,
          classes: [
            { class: 'VOI', date: emptyEvent.startDate, groups: [] },
            { class: 'ALO', date: emptyEvent.startDate, groups: [] },
          ],
          eventType: 'NOWT',
        }

        expect(VALIDATORS.classes?.(event, true)).toEqual({
          key: 'classesGroups',
          opts: { field: 'classes', length: 2, list: ['ALO', 'VOI'] },
        })
      })

      it('accepts every NOWT class when each has at least one kp day', () => {
        const event: PartialEvent = {
          ...emptyEvent,
          classes: [
            { class: 'ALO', date: emptyEvent.startDate, groups: ['kp'] },
            { class: 'AVO', date: emptyEvent.endDate, groups: ['kp'] },
          ],
          eventType: 'NOWT',
        }

        expect(VALIDATORS.classes?.(event, true)).toBe(false)
      })
    })

    describe('cost', () => {
      it('returns false when not required', () => {
        const event: PartialEvent = { ...emptyEvent, cost: undefined }
        expect(VALIDATORS.cost?.(event, false)).toBe(false)
      })

      it('returns true when required and missing', () => {
        const event: PartialEvent = { ...emptyEvent, cost: undefined }
        expect(VALIDATORS.cost?.(event, true)).toBe(true)
      })

      it('returns false when required and present', () => {
        const event: PartialEvent = { ...emptyEvent, cost: 10 }
        expect(VALIDATORS.cost?.(event, true)).toBe(false)
      })
    })

    describe('headquarters', () => {
      it.each`
        headquarters              | required | expected
        ${{ zipCode: undefined }} | ${false} | ${false}
        ${{ zipCode: '' }}        | ${false} | ${false}
        ${{ zipCode: '' }}        | ${false} | ${false}
        ${{ zipCode: '33101' }}   | ${false} | ${false}
        ${{ zipCode: '33101' }}   | ${true}  | ${false}
        ${{ zipCode: '' }}        | ${true}  | ${false}
        ${{ zipCode: 'abba' }}    | ${false} | ${'zipCode'}
        ${{ zipCode: '1234' }}    | ${true}  | ${'zipCode'}
        ${{ zipCode: '123456' }}  | ${true}  | ${'zipCode'}
      `('when headquarters is %p, required is %p, it should return %p', ({ headquarters, required, expected }) => {
        expect(VALIDATORS.headquarters?.({ ...emptyEvent, headquarters }, required)).toEqual(expected)
      })
    })
  })

  describe('costMember', () => {
    it('should return false when costMember is less than or equal to cost', () => {
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost: 10, costMember: 10 }, true)).toBe(false)
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost: 10, costMember: 5 }, true)).toBe(false)
    })

    it('should return costMemberHigh when costMember is greater than cost', () => {
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost: 10, costMember: 11 }, true)).toBe('costMemberHigh')
    })

    it('should handle complex cost objects', () => {
      const cost = { earlyBird: { cost: 8, days: 5 }, normal: 10 }
      const costMember = { earlyBird: { cost: 8, days: 5 }, normal: 10 }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('should return costMemberHigh for complex cost objects', () => {
      const cost = { earlyBird: { cost: 8, days: 5 }, normal: 10 }
      const costMember = { earlyBird: { cost: 9, days: 5 }, normal: 10 }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toEqual({
        key: 'costMemberHigh',
        opts: { field: 'costMember', list: ['earlyBird'] },
      })
    })

    it('should handle breed costs', () => {
      const cost = { breed: { '110': 8 }, normal: 10 }
      const costMember = { breed: { '110': 8 }, normal: 10 }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('should return costMemberHigh for breed costs', () => {
      const cost = { breed: { '110': 8 }, normal: 10 }
      const costMember = { breed: { '110': 9 }, normal: 10 }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toEqual({
        key: 'costMemberHigh',
        opts: { field: 'costMember', list: ['breed[110]'] },
      })
    })

    it('should handle optional additional costs', () => {
      const cost = {
        normal: 10,
        optionalAdditionalCosts: [{ cost: 5, description: { fi: 'Test' } }],
      }
      const costMember = {
        normal: 10,
        optionalAdditionalCosts: [{ cost: 5, description: { fi: 'Test' } }],
      }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('should return costMemberHigh for optional additional costs', () => {
      const cost = {
        normal: 10,
        optionalAdditionalCosts: [{ cost: 5, description: { fi: 'Test' } }],
      }
      const costMember = {
        normal: 10,
        optionalAdditionalCosts: [{ cost: 6, description: { fi: 'Test' } }],
      }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toEqual({
        key: 'costMemberHigh',
        opts: { field: 'costMember', list: ['optionalAdditionalCosts[0]'] },
      })
    })

    it('returns false when cost is object and costMember is number', () => {
      const cost = { normal: 10 }
      const costMember = 5
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('returns false when costMember is missing', () => {
      const cost = 10
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember: undefined }, true)).toBe(false)
    })

    it('returns false when cost is missing', () => {
      const costMember = 10
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost: undefined, costMember }, true)).toBe(false)
    })

    it('handles missing optionalAdditionalCosts in cost object', () => {
      const cost = { normal: 10 } // No optionalAdditionalCosts
      const costMember = { normal: 10, optionalAdditionalCosts: [{ cost: 5, description: { fi: 'Test' } }] }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('handles missing optionalAdditionalCosts in costMember object', () => {
      const cost = { normal: 10, optionalAdditionalCosts: [{ cost: 5, description: { fi: 'Test' } }] }
      const costMember = { normal: 10 } // No optionalAdditionalCosts
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('handles missing breed in cost object', () => {
      const cost = { normal: 10 } // No breed
      const costMember = { breed: { '110': 8 }, normal: 10 }
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })

    it('handles missing breed in costMember object', () => {
      const cost = { breed: { '110': 8 }, normal: 10 }
      const costMember = { normal: 10 } // No breed
      expect(VALIDATORS.costMember?.({ ...emptyEvent, cost, costMember }, true)).toBe(false)
    })
  })

  describe('requiredFields()', () => {
    it('merges requirements from draft and tentative into confirmed and resolves function flags', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'NOME-B', state: 'confirmed' }
      const req = requiredFields(event)

      // From draft
      expect(req.required.startDate).toBe(true)
      expect(req.required.endDate).toBe(true)
      expect(req.required.eventType).toBe(true)
      expect(req.required.organizer).toBe(true)
      expect(req.required.secretary).toBe(true)
      // The "state" that last set startDate is "draft" because inclusion order overwrites
      expect(req.state.startDate).toBe('draft')

      // From tentative
      expect(req.required.location).toBe(true)
      expect(req.state.location).toBe('tentative')

      // From confirmed: classes conditional must resolve to true for NOME-B
      expect(req.required.classes).toBe(true)
      expect(req.state.classes).toBe('confirmed')
    })

    it('is true for NOWT', () => {
      const req = requiredFields({ ...emptyEvent, eventType: 'NOWT', state: 'confirmed' })
      expect(req.required.classes).toBe(true)
    })
    it('is false for non-matching types', () => {
      const req = requiredFields({ ...emptyEvent, eventType: 'SOME', state: 'confirmed' })
      expect(req.required.classes).toBeFalsy()
    })

    it('handles undefined event state', () => {
      const event: PartialEvent = { ...emptyEvent, state: undefined }
      const req = requiredFields(event)
      // Should default to 'draft' state
      expect(req.required.startDate).toBe(true)
      expect(req.required.endDate).toBe(true)
      expect(req.required.eventType).toBe(true)
      expect(req.required.organizer).toBe(true)
      expect(req.required.secretary).toBe(true)
      expect(req.state.startDate).toBe('draft')
    })

    it('handles non-standard event states', () => {
      const event: PartialEvent = { ...emptyEvent, state: 'picked' }
      const req = requiredFields(event)
      // 'picked' should include 'confirmed' state requirements
      expect(req.required.classes).toBeDefined()
      expect(req.required.judges).toBe(true)
      expect(req.required.places).toBe(true)
    })
  })

  describe('retrieveType (KOE-1570)', () => {
    const errorOf = (event: PartialEvent) =>
      validateEventField(event, 'retrieveType', !!requiredFields(event).required.retrieveType)
    const missing = { key: 'validationError', opts: { field: 'retrieveType', state: 'draft' } }

    it.each(['NOME-B', 'NOME-B SM'])('is required for a %s draft', (eventType) => {
      expect(errorOf({ ...emptyEvent, eventType, state: 'draft' })).toEqual(missing)
    })

    it.each(['game', 'dummies'] as const)('accepts %s', (retrieveType) => {
      expect(errorOf({ ...emptyEvent, eventType: 'NOME-B', retrieveType, state: 'draft' })).toBe(false)
    })

    it('is missing again when the form clears it with a null', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'NOME-B', retrieveType: 'game', state: 'draft' }
      expect(errorOf(merge(event, { retrieveType: null }))).toEqual(missing)
    })

    it.each([
      ['the other official types', 'NOU'],
      // KOE-1505: it may say it, but events published before the choice have none and still save.
      ['an unofficial event', 'Koulutus'],
    ])('is not asked of %s', (_name, eventType) => {
      expect(errorOf({ ...emptyEvent, eventType, state: 'confirmed' })).toBe(false)
    })
  })

  // KOE-674: the form holds the own classes to the rule the save does (`ownClassErrors`).
  describe('ownClasses', () => {
    const derby: PartialEvent = {
      ...emptyEvent,
      classes: [{ class: 'DERBY', date: '2099-06-06' }],
      eventType: 'Harjoitus',
      ownClasses: [{ code: 'DERBY', name: { fi: 'Derby' } }],
    }

    it('takes own classes the save takes', () => {
      expect(validateEventField(derby, 'ownClasses', false)).toBe(false)
    })

    it('names the own classes the save would refuse', () => {
      const event: PartialEvent = {
        ...derby,
        ownClasses: [
          { code: 'DERBY', name: { fi: '' } },
          { code: 'VET', name: { fi: 'Veteraanit' } },
        ],
      }
      expect(validateEventField(event, 'ownClasses', false)).toEqual({
        key: 'ownClasses',
        opts: { field: 'ownClasses', length: 2, list: ['DERBY', 'VET'], state: 'confirmed', type: 'Harjoitus' },
      })
    })
  })

  it('holds the own classes to the classes cancelled entries are in, as the save does', () => {
    const event: PartialEvent = {
      ...emptyEvent,
      classes: [{ class: 'YKS', date: '2099-06-06' }],
      eventType: 'Harjoitus',
      ownClasses: [{ code: 'YKS', name: { fi: 'Yksilö' } }],
    }
    expect(validateEventField(event, 'ownClasses', false, { enteredClasses: ['VET'] })).toEqual({
      key: 'ownClasses',
      opts: { field: 'ownClasses', length: 1, list: ['VET'], state: 'confirmed', type: 'Harjoitus' },
    })
  })

  describe('an own class without a code', () => {
    it('keeps the form from saving, named by a placeholder', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [],
        eventType: 'Harjoitus',
        ownClasses: [{ code: '', name: {} }],
      }
      expect(validateEventField(event, 'ownClasses', false)).toEqual({
        key: 'ownClasses',
        opts: { field: 'ownClasses', length: 1, list: ['?'], state: 'confirmed', type: 'Harjoitus' },
      })
    })
  })

  // KOE-1723: an unofficial trial that follows an official format asks for no judges, neither a count
  // nor a judge for each class (the user's decision); the official format keeps its rule.
  describe('the judges of an unofficial trial that follows an official format', () => {
    const pirkka: PartialEvent = {
      ...emptyEvent,
      classes: [
        { class: 'YKS', date: '2099-06-06' },
        { class: 'VET', date: '2099-06-06' },
      ],
      eventType: 'Pirkka',
      officialFormat: 'NOWT',
      ownClasses: [
        { code: 'YKS', name: { fi: 'Yksilö' } },
        { code: 'VET', name: { fi: 'Veteraanit' } },
      ],
      state: 'confirmed',
    }

    it.each([
      ['no judge', []],
      ['one judge', [{ id: 1, name: 'Yksi' }]],
    ])('takes %s', (_name, judges) => {
      expect(validateEventField({ ...pirkka, judges }, 'judges', true)).toBe(false)
    })

    it('asks for no judge for each class where it follows the B-trial', () => {
      const judges = [{ id: 1, name: 'Yksi' }]
      expect(validateEventField({ ...pirkka, judges, officialFormat: 'NOME-B' }, 'judges', true)).toBe(false)
    })

    it('still asks an official NOWT for two judges', () => {
      const nowt: PartialEvent = {
        ...emptyEvent,
        eventType: 'NOWT',
        judges: [{ id: 1, name: 'Yksi' }],
        state: 'confirmed',
      }
      expect(validateEventField(nowt, 'judges', true)).toMatchObject({ key: 'judgeCount' })
    })
  })

  // KOE-1742: an unofficial trial needs its classes because of the format it follows, not because of its
  // own type, and the error says so; the official trial's error stays as it was.
  describe('the classes of an unofficial trial that follows an official format', () => {
    const followed = (officialFormat: 'NOWT' | 'NOME-B'): PartialEvent => ({
      ...emptyEvent,
      classes: [],
      eventType: 'EPÄVIRALLINEN',
      officialFormat,
      state: 'confirmed',
    })

    it.each(['NOWT', 'NOME-B'] as const)('names %s as the reason', (format) => {
      const event = followed(format)
      expect(validateEventField(event, 'classes', !!requiredFields(event).required.classes)).toEqual({
        key: 'classesFollowed',
        opts: { field: 'classes', format, state: 'confirmed', type: 'EPÄVIRALLINEN' },
      })
    })

    it('asks no classes of an unofficial trial that follows no format', () => {
      const event: PartialEvent = { ...followed('NOWT'), officialFormat: undefined }
      expect(validateEventField(event, 'classes', !!requiredFields(event).required.classes)).toBe(false)
    })
  })

  describe('validateEventField()', () => {
    it('returns validationError for unknown fields when required and empty', () => {
      const event: PartialEvent = { ...emptyEvent, name: '', state: 'draft' }
      const res = validateEventField(event, 'name', true)
      expect(res).toEqual({
        key: 'validationError',
        opts: { field: 'name', state: 'draft' },
      })
    })

    it('handles undefined event state', () => {
      const event: PartialEvent = { ...emptyEvent, secretary: undefined, state: undefined }
      const res = validateEventField(event, 'secretary', true)
      expect(res).toEqual({
        key: 'validationError',
        opts: { field: 'secretary', state: 'draft' }, // Should default to 'draft'
      })
    })

    it('returns a string key for validators that yield string (e.g., classes)', () => {
      const event: PartialEvent = { ...emptyEvent, classes: [], eventType: 'NOWT', state: 'confirmed' }
      const res = validateEventField(event, 'classes', true)
      expect(res).toEqual({
        key: 'classes',
        opts: { field: 'classes', state: 'confirmed', type: 'NOWT' },
      })
    })

    it('returns an object for validators that yield structured errors (e.g., judgeCount)', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        eventType: 'NOME-A',
        judges: [{ id: 1, name: 'Only One' }],
        state: 'confirmed',
      }
      const res = validateEventField(event, 'judges', true)
      expect(res).toEqual({
        key: 'judgeCount',
        opts: { field: 'judges', length: 2, state: 'confirmed', type: 'NOME-A' },
      })
    })
  })

  describe('judges', () => {
    it('requires 2 judges for NOWT or NOME-A and 1 for others', () => {
      // NOWT: requires 2
      const nowt: PartialEvent = {
        ...emptyEvent,
        eventType: 'NOWT',
        judges: [{ id: 1, name: 'T1' }],
        state: 'confirmed',
      }
      expect(VALIDATORS.judges?.(nowt, true)).toEqual({
        key: 'judgeCount',
        opts: { field: 'judges', length: 2 },
      })

      // Non-NOWT/A: requires 1 (ok when one judge present and classes have judges assigned)
      const other: PartialEvent = {
        ...emptyEvent,
        classes: [{ class: 'ALO', date: emptyEvent.startDate, judge: { id: 1, name: 'T1' } }], // Assign judge to class
        eventType: 'SOME',
        judges: [{ id: 1, name: 'T1' }],
        state: 'confirmed',
      }
      expect(VALIDATORS.judges?.(other, true)).toBe(false)
    })

    it('requires class judge assignment for non-NOWT event types', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [
          { class: 'ALO', date: emptyEvent.startDate },
          { class: 'VOI', date: emptyEvent.startDate, judge: { id: 99, name: 'T99' } },
        ],
        eventType: 'NOME-B',
        state: 'confirmed',
      }
      const res = VALIDATORS.judges?.(event, true)
      expect(res).toEqual({
        key: 'classesJudge',
        opts: { field: 'judges', length: 1, list: ['ALO'] },
      })
    })

    it('names each class without a judge once, as ALO, AVO, VOI (KOE-1596)', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [
          { class: 'VOI', date: emptyEvent.startDate },
          { class: 'ALO', date: emptyEvent.startDate },
          { class: 'VOI', date: emptyEvent.endDate },
          { class: 'AVO', date: emptyEvent.endDate, judge: { id: 99, name: 'T99' } },
        ],
        eventType: 'NOME-B',
        state: 'confirmed',
      }
      expect(VALIDATORS.judges?.(event, true)).toEqual({
        key: 'classesJudge',
        opts: { field: 'judges', length: 2, list: ['ALO', 'VOI'] },
      })
    })

    it('does not require class judge assignment for NOWT', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [{ class: 'ALO', date: emptyEvent.startDate }],
        eventType: 'NOWT',
        state: 'confirmed',
      }
      // Only min-count matters, not per-class assignment
      const res = VALIDATORS.judges?.(event, true)
      expect(res === false || (typeof res === 'object' && res.key === 'judgeCount')).toBe(true)
    })

    it('returns false for NOWT with sufficient judges (covers line 150)', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [
          { class: 'ALO', date: emptyEvent.startDate },
          { class: 'VOI', date: emptyEvent.startDate },
        ],
        eventType: 'NOWT',
        judges: [
          { id: 1, name: 'Judge 1' },
          { id: 2, name: 'Judge 2' },
        ], // Sufficient judges for NOWT
        state: 'confirmed',
      }
      // NOWT with enough judges should return false (line 150)
      const res = VALIDATORS.judges?.(event, true)
      expect(res).toBe(false)
    })

    it('returns false when required is false', () => {
      const ev: PartialEvent = { ...emptyEvent, judges: [] }
      expect(VALIDATORS.judges?.(ev, false)).toBe(false)
    })

    describe('Mock trial (KOE-1357)', () => {
      const judge = (id: number, eventTypes: string[], mockTrial?: boolean): Judge => ({
        active: true,
        district: '',
        email: '',
        eventTypes,
        id,
        languages: [],
        location: '',
        mockTrial,
        name: `Judge ${id}`,
        phone: '',
      })
      const aTrialJudge = judge(1, ['NOME-A'])
      const namedNowtJudge = judge(2, ['NOWT'], true)
      const nowtJudge = judge(3, ['NOWT'])
      const bTrialJudge = judge(4, ['NOME-B'])
      const directory = [aTrialJudge, namedNowtJudge, nowtJudge, bTrialJudge]
      const mockTrial = (...judges: Judge[]): PartialEvent => ({
        ...emptyEvent,
        eventType: 'NOWT',
        judges: judges.map(({ id, name }) => ({ id, name, official: true })),
        mockTrial: true,
        state: 'confirmed',
      })

      it('needs two judges who may judge a Mock trial on their own', () => {
        expect(VALIDATORS.judges?.(mockTrial(aTrialJudge, nowtJudge), true, { judges: directory })).toEqual({
          key: 'mockTrialJudges',
          opts: { field: 'judges', length: 2 },
        })
        expect(VALIDATORS.judges?.(mockTrial(nowtJudge, bTrialJudge), true, { judges: directory })).toEqual({
          key: 'mockTrialJudges',
          opts: { field: 'judges', length: 2 },
        })
      })

      it('is satisfied by an A-trial judge and a NOWT judge named for Mock trials', () => {
        expect(
          VALIDATORS.judges?.(mockTrial(aTrialJudge, namedNowtJudge, nowtJudge), true, { judges: directory })
        ).toBe(false)
      })

      it('still asks for the two judges every working test needs first', () => {
        expect(VALIDATORS.judges?.(mockTrial(aTrialJudge), true, { judges: directory })).toEqual({
          key: 'judgeCount',
          opts: { field: 'judges', length: 2 },
        })
      })

      it('leaves the rights unjudged without the judge directory', () => {
        expect(VALIDATORS.judges?.(mockTrial(nowtJudge, bTrialJudge), true)).toBe(false)
      })

      it('does not apply to a working test that is no Mock trial', () => {
        const event = { ...mockTrial(nowtJudge, bTrialJudge), mockTrial: false }
        expect(VALIDATORS.judges?.(event, true, { judges: directory })).toBe(false)
      })

      it('reaches the form through validateEvent', () => {
        const errors = validateEvent(mockTrial(aTrialJudge, nowtJudge), { judges: directory })
        expect(errors).toContainEqual({
          key: 'mockTrialJudges',
          opts: { field: 'judges', length: 2, state: 'confirmed', type: 'NOWT' },
        })
      })
    })

    it('counts judges with only name but no id', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [],
        eventType: 'NOME-A',
        judges: [
          { name: 'Judge with name only' }, // No id
          { name: 'Another judge with name only' }, // No id
        ],
      }
      const result = VALIDATORS.judges?.(event, true)
      expect(result).toBe(false) // Should pass with 2 judges for NOME-A
    })

    it('handles array judges in class assignment validation', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [
          { class: 'ALO', date: emptyEvent.startDate, judge: [] }, // Empty array judge
          { class: 'VOI', date: emptyEvent.startDate, judge: [{ id: 1, name: 'Judge 1' }] }, // Non-empty array judge
        ],
        eventType: 'NOME-B',
        judges: [{ id: 1, name: 'Judge 1' }],
        state: 'confirmed',
      }
      const res = VALIDATORS.judges?.(event, true)
      expect(res).toEqual({
        key: 'classesJudge',
        opts: { field: 'judges', length: 1, list: ['ALO'] },
      })
    })
  })

  describe('places', () => {
    it('returns validationError when required and overall places missing (non NOME-B)', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'SOME', places: undefined, state: 'confirmed' }
      const res = validateEventField(event, 'places', true)
      expect(res).toEqual({
        key: 'validationError',
        opts: { field: 'places', state: 'confirmed' },
      })
    })

    it('returns placesClass with list of classes missing places for NOME-B', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [
          { class: 'ALO', date: emptyEvent.startDate },
          { class: 'VOI', date: emptyEvent.startDate, places: 5 },
        ],
        eventType: 'NOME-B',
        places: 10, // overall places exist (not undefined/falsy)
        state: 'confirmed',
      }
      const res = VALIDATORS.places?.(event, true)
      expect(res).toEqual({
        key: 'placesClass',
        opts: { field: 'places', length: 1, list: ['ALO'] },
      })
    })

    it('names each class without places once, as ALO, AVO, VOI (KOE-1596)', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [
          { class: 'VOI', date: emptyEvent.startDate },
          { class: 'ALO', date: emptyEvent.startDate },
          { class: 'VOI', date: emptyEvent.endDate },
          { class: 'AVO', date: emptyEvent.endDate, places: 5 },
        ],
        eventType: 'NOME-B',
        places: 10,
        state: 'confirmed',
      }
      expect(VALIDATORS.places?.(event, true)).toEqual({
        key: 'placesClass',
        opts: { field: 'places', length: 2, list: ['ALO', 'VOI'] },
      })
    })

    it('returns true when required and overall places missing for non NOME-B', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'SOME', places: undefined }
      expect(VALIDATORS.places?.(event, true)).toBe(true)
    })

    it('returns false when places exist and not NOME-B', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'SOME', places: 10 }
      expect(VALIDATORS.places?.(event, true)).toBe(false)
    })

    it('returns false when not required', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'SOME', places: undefined }
      expect(VALIDATORS.places?.(event, false)).toBe(false)
    })
  })

  describe('contactInfo', () => {
    it('returns contactInfo when neither official nor secretary is shown', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        contactInfo: { official: {}, secretary: {} },
        state: 'confirmed',
      }
      expect(VALIDATORS.contactInfo?.(event, true)).toBe('contactInfo')
    })

    it('requires secretary email when required even if official is shown', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        contactInfo: { official: { phone: '111' }, secretary: { name: 'X' } },
        state: 'confirmed',
      }
      expect(VALIDATORS.contactInfo?.(event, true)).toBe('secretaryEmail')
    })
  })

  describe('startDate/endDate', () => {
    it('fail for past dates when required', () => {
      // emptyEvent dates are in the past
      expect(VALIDATORS.startDate?.(emptyEvent, true)).toBe('startDate')
      expect(VALIDATORS.endDate?.(emptyEvent, true)).toBe('endDate')
    })

    it('does not flag a trial that ends today as past (KOE-1545)', () => {
      vi.useFakeTimers()
      // 23:30 Finnish time on 17.10.2026, and the trial's last day is the 17th.
      vi.setSystemTime(new Date('2026-10-17T20:30:00.000Z'))
      try {
        const event: PartialEvent = { ...emptyEvent, endDate: '2026-10-17' }
        expect(VALIDATORS.endDate?.(event, true)).toBe(false)
        expect(VALIDATORS.endDate?.({ ...event, endDate: '2026-10-16' }, true)).toBe('endDate')
      } finally {
        vi.useRealTimers()
      }
    })

    it('allows past dates for drafts', () => {
      const event: PartialEvent = { ...emptyEvent, state: 'draft' }

      expect(VALIDATORS.startDate?.(event, true)).toBe(false)
      expect(VALIDATORS.endDate?.(event, true)).toBe(false)
    })

    it('allows past dates for unsaved events', () => {
      const event: PartialEvent = { ...emptyEvent, id: '' }

      expect(VALIDATORS.startDate?.(event, true)).toBe(false)
      expect(VALIDATORS.endDate?.(event, true)).toBe(false)
    })

    it('return false for past dates when not required', () => {
      expect(VALIDATORS.startDate?.(emptyEvent, false)).toBe(false)
      expect(VALIDATORS.endDate?.(emptyEvent, false)).toBe(false)
    })
  })

  describe('validateEvent()', () => {
    it('collects errors across fields', () => {
      // emptyEvent is in the past, so start/end date validators should surface when required via inclusion
      const errors = validateEvent(emptyEvent)
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'startDate' }),
          expect.objectContaining({ key: 'endDate' }),
        ])
      )
    })

    it('returns detailed objects for structured validators', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        classes: [{ class: 'ALO', date: emptyEvent.startDate }],
        contactInfo: { official: { phone: '111' }, secretary: { name: 'X' } },
        cost: undefined,
        entryEndDate: undefined,
        entryStartDate: undefined,
        eventType: 'NOME-B',
        headquarters: undefined,
        judges: [],
        places: undefined,
        state: 'confirmed',
      }
      const errors = validateEvent(event)

      // Expect a mix of structured and generic errors without asserting the full set
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'judgeCount' }),
          expect.objectContaining({ key: 'validationError', opts: expect.objectContaining({ field: 'cost' }) }),
          expect.objectContaining({
            key: 'validationError',
            opts: expect.objectContaining({ field: 'entryStartDate' }),
          }),
          expect.objectContaining({ key: 'validationError', opts: expect.objectContaining({ field: 'entryEndDate' }) }),
          expect.objectContaining({ key: 'validationError', opts: expect.objectContaining({ field: 'places' }) }),
          expect.objectContaining({ key: 'secretaryEmail' }),
          expect.objectContaining({ key: 'startDate' }),
          expect.objectContaining({ key: 'endDate' }),
        ])
      )
    })

    it('requires official for OFFICIAL_EVENT_TYPES', () => {
      const event: PartialEvent = {
        ...emptyEvent,
        eventType: 'NOME-B',
        official: undefined,
        state: 'confirmed',
      }
      const errors = validateEvent(event)
      expect(errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ key: 'validationError', opts: expect.objectContaining({ field: 'official' }) }),
        ])
      )
    })

    it('does not require official for non-official event types', () => {
      const event: PartialEvent = { ...emptyEvent, eventType: 'SOME', official: undefined, state: 'confirmed' }
      const errors = validateEvent(event)
      // Ensure no error object with field 'official'
      expect(errors.find((e) => e.opts.field === 'official')).toBeUndefined()
    })

    it('logs to console in development environment', () => {
      vi.spyOn(env, 'isDevEnv').mockReturnValue(true)
      const consoleSpy = vi.spyOn(console, 'debug').mockImplementation(() => {})
      const event: PartialEvent = { ...emptyEvent, eventType: 'SOME', official: undefined, state: 'confirmed' }
      const errors = validateEvent(event)

      expect(errors).toHaveLength(3)
      expect(consoleSpy).toHaveBeenCalledTimes(3)
    })
  })
})
