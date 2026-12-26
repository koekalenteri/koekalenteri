import type { TFunction } from 'i18next'
import type {
  ClassKey,
  DeepPartial,
  EventClass,
  JsonConfirmedEvent,
  JsonQualifyingResult,
  JsonRegistration,
  QualifyingResult,
  Registration,
  RegistrationClass,
} from '../types'
import type { InvitationAttachmentRegistration, SortableRegistration } from './registration'
import i18n from 'i18next'
import { eventWithStaticDates } from '../__mockData__/events'
import { registrationWithStaticDates } from '../__mockData__/registrations'
import { legacyDayValue } from '../test-utils/finnishDays'
import { compareRegistrationClasses } from './event'
import { getPaymentPicture } from './payment'
import { PRIORITY_INVITED, PRIORITY_MEMBER, PRIORIZED_BREED_CODES } from './priority'
import {
  ADMIN_PROTECTED_REGISTRATION_FIELDS,
  canRefund,
  createRegistrationDraft,
  GROUP_KEY_CANCELLED,
  GROUP_KEY_RESERVE,
  getCurrentInvitationAttachment,
  getHandlingPerson,
  getInvitationReadStatus,
  getLastEmailText,
  getNextClass,
  getOwnerRole,
  getParticipantMessageInfo,
  getPayingPerson,
  getRegistrationActorName,
  getRegistrationClass,
  getRegistrationEmails,
  getRegistrationEmailTemplateData,
  getRegistrationGroupKey,
  getRegistrationGroupTime,
  getRegistrationNumberingGroupKey,
  getSelectedAdditionalCosts,
  getSentInvitationAttachment,
  handlingPersonIsMember,
  hasInvalidRegistrationArrayFields,
  hasPriority,
  hasRefundableBalance,
  isAdminRegistrationOperationField,
  isCompleteRegistration,
  isFinishedEntry,
  isInvitationAwaitingPayment,
  isKeyRespelling,
  isMember,
  isPayerTemplate,
  isPredefinedReason,
  isPublicRegistrationOperationField,
  isRegistrationCancelClosed,
  isRegistrationClass,
  isRegistrationContentLocked,
  isRegistrationEditingClosed,
  isScorableRegistration,
  isStarter,
  meetsRestrictions,
  nomeBChQualificationStartDay,
  priorityDescriptionKey,
  REGISTRATION_MONEY_FIELDS,
  registrationActor,
  registrationSort,
  removedKeptRegistrationField,
  resolveInvitationRead,
  resolveOwnerPerson,
  resolveOwnerSelection,
  selectsSomeoneElse,
  shouldSendInvitationAfterPayment,
  shouldSendInvitationToRegistration,
  withoutAdminProtectedFields,
  withoutParticipantResponses,
  withoutRegistrationMoney,
  withoutSourceEventState,
  withRegistrationOverrides,
} from './registration'

describe('lib/registration', () => {
  describe('createRegistrationDraft', () => {
    it('creates a participant draft with participant-only defaults', () => {
      const registration = createRegistrationDraft('participant')

      expect(registration).toEqual(
        expect.objectContaining({
          creationIdempotencyKey: expect.stringMatching(/^.{32}$/),
          qualifies: false,
          qualifyingResults: [],
          state: 'creating',
        })
      )
    })

    it('creates an admin draft without participant-only defaults and with fresh nested data', () => {
      const first = createRegistrationDraft('admin')
      const second = createRegistrationDraft('admin')

      expect(first).not.toHaveProperty('qualifies')
      expect(first).not.toHaveProperty('state')
      expect(first.creationIdempotencyKey).not.toBe(second.creationIdempotencyKey)
      expect(first.dog).not.toBe(second.dog)
      expect(first.owner).not.toBe(second.owner)
    })
  })

  describe('getSelectedAdditionalCosts', () => {
    const first = { cost: 5, description: { fi: 'Ensimmäinen' } }
    const second = { cost: 10, description: { fi: 'Toinen' } }
    const event = {
      cost: { normal: 30, optionalAdditionalCosts: [first, second] },
      costMember: 25,
      entryStartDate: '2026-01-01' as const,
    }
    const registration = {
      createdAt: new Date('2026-01-02'),
      dog: { breedCode: '110' as const },
      optionalCosts: [1, 99, 0],
    }

    it('returns selected existing costs in registration order', () => {
      expect(getSelectedAdditionalCosts(event, registration)).toEqual([second, first])
    })

    it('returns no additional costs for a legacy numeric event cost', () => {
      expect(getSelectedAdditionalCosts({ ...event, cost: 30 }, registration)).toEqual([])
    })
  })

  describe('isFinishedEntry', () => {
    it.each([
      ['ready', true],
      ['creating', false],
      [undefined, false],
    ] as const)('state %s: %s', (state, expected) => {
      expect(isFinishedEntry({ state })).toBe(expected)
    })
  })

  describe('isPublicRegistrationOperationField', () => {
    it.each(['results', 'dates', 'notes', 'cancelled'])('allows participant-editable field %s', (field) => {
      expect(isPublicRegistrationOperationField(field)).toBe(true)
    })

    it.each(['qualifyingResults', 'updatedAt', 'payment', 'group', 'eventId', 'id'])(
      'rejects server-managed field %s',
      (field) => {
        expect(isPublicRegistrationOperationField(field)).toBe(false)
      }
    )
  })

  describe('hasInvalidRegistrationArrayFields', () => {
    it('accepts registration array fields as arrays', () => {
      expect(
        hasInvalidRegistrationArrayFields(
          { dates: [], dog: { results: [] }, optionalCosts: [], qualifyingResults: [], results: [] },
          true
        )
      ).toBe(false)
    })

    it.each([
      { dates: {} },
      { dog: { results: {} } },
      { optionalCosts: {} },
      { qualifyingResults: {} },
      { results: {} },
    ])('rejects an object-shaped array field: %p', (registration) => {
      expect(hasInvalidRegistrationArrayFields(registration)).toBe(true)
    })

    it('requires mandatory arrays only when validating a complete registration', () => {
      expect(hasInvalidRegistrationArrayFields({ notes: 'patch' })).toBe(false)
      expect(hasInvalidRegistrationArrayFields({ notes: 'registration' }, true)).toBe(true)
    })
  })

  describe('getRegistrationClass', () => {
    it('prefers class and falls back to the format of the event', () => {
      expect(getRegistrationClass({ class: 'ALO' }, { eventType: 'NOME-B' })).toBe('ALO')
      expect(getRegistrationClass({}, { eventType: 'NOU' })).toBe('NOU')
    })

    // KOE-1718: a classless trial's key is the official type it follows, as its results are spelled.
    it('keys a classless trial by the official type it follows', () => {
      expect(getRegistrationClass({}, { eventType: 'NOU-harjoitus', officialFormat: 'NOU' })).toBe('NOU')
      expect(getRegistrationClass({}, { eventType: 'NOU-harjoitus' })).toBe('NOU-harjoitus')
    })
  })

  // A two-day trial whose ALO class has been judged while AVO still runs (KOE-1388, KOE-1584).
  describe('registration editing rules', () => {
    const event = {
      classes: [
        { class: 'ALO' as const, state: 'ended' as const },
        { class: 'AVO' as const, state: 'started' as const },
      ],
      endDate: '2021-02-11',
      entryEndDate: '2021-02-07',
      entryStartDate: '2021-02-01',
      eventType: 'NOME-B',
      startDate: '2021-02-10',
      state: 'started' as const,
    }
    const avo = { class: 'AVO', eventType: 'NOME-B' }

    const alo = { class: 'ALO', eventType: 'NOME-B' }
    const at = (stamp: string) => new Date(`${stamp}+02:00`)

    it.each([
      ['while entry is open', '2021-02-05T12:00:00', false, false],
      ['between the close of entry and the trial', '2021-02-08T12:00:00', false, true],
      ['on the first day', '2021-02-10T12:00:00', false, false],
      ['on the last day', '2021-02-11T23:59:00', false, false],
      ['the day after the last day', '2021-02-12T00:00:01', true, true],
    ])('reads the days for a class still running %s', (_label, stamp, editingClosed, contentLocked) => {
      expect(isRegistrationEditingClosed(event, avo, at(stamp))).toBe(editingClosed)
      expect(isRegistrationContentLocked(event, avo, at(stamp))).toBe(contentLocked)
    })

    it('closes both for an entry whose class has been judged', () => {
      expect(isRegistrationEditingClosed(event, alo, at('2021-02-10T12:00:00'))).toBe(true)
      expect(isRegistrationContentLocked(event, alo, at('2021-02-10T12:00:00'))).toBe(true)
    })

    // The participant's own cancellation closes with the Finnish day before the trial: from then on
    // the dog is expected, and only the secretary takes it off the list (KOE-1590).
    it.each([
      ['while entry is open', '2021-02-05T12:00:00', false],
      ['on the last moment of the second day before the trial', '2021-02-08T23:59:59', false],
      ['from the Finnish midnight that starts the day before the trial', '2021-02-09T00:00:00', true],
      ['on the first day', '2021-02-10T12:00:00', true],
      ['on the last day', '2021-02-11T23:59:00', true],
      ['the day after the last day', '2021-02-12T00:00:01', true],
    ])('closes the cancellation of a class still running %s', (_label, stamp, cancelClosed) => {
      expect(isRegistrationCancelClosed(event, avo, at(stamp))).toBe(cancelClosed)
    })

    // A row stored before KOE-1547 holds the trial's start as the Finnish midnight instant; it names
    // the same day as the key.
    it.each([
      ['2021-02-08T23:59:59', false],
      ['2021-02-09T00:00:00', true],
    ])('reads a start stored as an instant at %s', (stamp, cancelClosed) => {
      const stored = { ...event, startDate: '2021-02-09T22:00:00.000Z' }
      expect(isRegistrationCancelClosed(stored, avo, at(stamp))).toBe(cancelClosed)
    })

    it('closes the cancellation once editing has closed, also without a start day', () => {
      const undated = { ...event, startDate: undefined }
      expect(isRegistrationCancelClosed(undated, avo, at('2021-02-09T12:00:00'))).toBe(false)
      expect(
        isRegistrationCancelClosed({ ...undated, state: 'ended' }, { eventType: 'NOU' }, at('2021-02-09T12:00:00'))
      ).toBe(true)
    })

    describe('on the clock', () => {
      afterEach(() => {
        vi.useRealTimers()
      })

      it.each([
        ['2021-02-08T21:59:59.000Z', false],
        ['2021-02-08T22:00:00.000Z', true],
      ])('reads today in Finland when the clock says %s', (instant, cancelClosed) => {
        vi.useFakeTimers({ now: new Date(instant), toFake: ['Date'] })
        expect(isRegistrationCancelClosed(event, avo)).toBe(cancelClosed)
      })
    })

    it('reads the event state for an entry with no class of its own', () => {
      const ended = { ...event, state: 'ended' as const }
      expect(isRegistrationEditingClosed(ended, { eventType: 'NOU' }, at('2021-02-10T12:00:00'))).toBe(true)
      expect(isRegistrationEditingClosed(event, { eventType: 'NOU' }, at('2021-02-10T12:00:00'))).toBe(false)
    })

    it('leaves out only what a response writes', () => {
      expect(
        withoutParticipantResponses({
          cancelled: true,
          cancelReason: 'sick',
          confirmed: true,
          invitationAttachmentRead: 'a',
          invitationRead: true,
          notes: 'kept',
        })
      ).toEqual({ notes: 'kept' })
    })
  })

  describe('hasPriority', () => {
    it('should return false when nobody is priorized', () => {
      expect(
        hasPriority(
          {},
          {
            handler: {
              membership: true,
            },
            owner: {
              membership: true,
            },
            priorityByInvitation: true,
          }
        )
      ).toEqual(false)
    })

    describe('membership priority', () => {
      const event = { priority: [PRIORITY_MEMBER] }

      it.each`
        owner    | handler  | result
        ${false} | ${false} | ${false}
        ${true}  | ${false} | ${0.5}
        ${false} | ${true}  | ${0.5}
        ${true}  | ${true}  | ${true}
      `(
        'should return $result when owner membersio is $owner and a separate handler membership is $handler',
        ({ owner, handler, result }) => {
          expect(
            hasPriority(event, {
              dog: {},
              handler: {
                membership: handler,
              },
              owner: {
                membership: owner,
              },
              ownerHandles: false,
              priorityByInvitation: true,
            })
          ).toEqual(result)
        }
      )

      // KOE-1598: an unset selection is the owner handling, as the form shows it, so a stored
      // handler's membership is not counted.
      it.each`
        owner    | handler  | result
        ${false} | ${true}  | ${false}
        ${true}  | ${false} | ${true}
      `(
        'should return $result for an unset selection when owner membership is $owner and stored handler membership is $handler',
        ({ owner, handler, result }) => {
          expect(
            hasPriority(event, { dog: {}, handler: { membership: handler }, owner: { membership: owner } })
          ).toEqual(result)
        }
      )
    })

    describe('priority by invitation', () => {
      const event = { priority: [PRIORITY_INVITED] }
      it('should return true when invited', () => {
        expect(hasPriority(event, { priorityByInvitation: true })).toEqual(true)
      })
      it('should return false when not invited', () => {
        expect(hasPriority(event, { priorityByInvitation: false })).toEqual(false)
        expect(hasPriority(event, {})).toEqual(false)
      })
    })

    describe('breed priority', () => {
      it.each(PRIORIZED_BREED_CODES)('should work for breedCode %p', (breedCode) => {
        expect(hasPriority({ priority: [breedCode] }, { dog: { breedCode } })).toEqual(true)
        expect(hasPriority({ priority: [...PRIORIZED_BREED_CODES] }, { dog: { breedCode } })).toEqual(true)

        expect(hasPriority({ priority: [breedCode] }, { dog: { breedCode: '1' } })).toEqual(false)
        expect(hasPriority({ priority: [breedCode] }, {})).toEqual(false)
      })
    })

    describe('NOME-B SM priority', () => {
      const NOME_B_VOI1: Readonly<QualifyingResult> = {
        class: 'VOI',
        date: '2024-06-06' as const,
        judge: 'Some One',
        location: 'Somewhere',
        official: false,
        result: 'VOI1',
        type: 'NOME-B',
      }
      const NOME_B_VOI2: Readonly<QualifyingResult> = {
        ...NOME_B_VOI1,
        result: 'VOI2',
      }
      const NOME_B_KVA_NEW: Readonly<QualifyingResult> = {
        ...NOME_B_VOI1,
        result: 'FI KVA-B',
      }
      const NOME_B_KVA_OLD: Readonly<QualifyingResult> = {
        ...NOME_B_KVA_NEW,
        date: '2023-06-06' as const,
      }
      it.each<Array<QualifyingResult> | Array<JsonQualifyingResult>>([
        [],
        [NOME_B_VOI1],
        [NOME_B_VOI1, NOME_B_VOI1],
        [NOME_B_VOI1, NOME_B_VOI1, NOME_B_VOI2],
        [NOME_B_VOI1, NOME_B_VOI1, NOME_B_KVA_NEW],
        JSON.parse(JSON.stringify([NOME_B_VOI1, NOME_B_VOI1, NOME_B_KVA_NEW])),
      ])('should return false when not prirized', (...qualifyingResults) => {
        expect(hasPriority({ eventType: 'NOME-B SM' }, { qualifyingResults })).toEqual(false)
      })

      it.each<Array<QualifyingResult>>([
        [NOME_B_VOI1, NOME_B_VOI1, NOME_B_VOI1],
        [NOME_B_VOI1, NOME_B_VOI1, NOME_B_KVA_OLD],
      ])('should return true when prirized', (...qualifyingResults) => {
        expect(hasPriority({ eventType: 'NOME-B SM' }, { qualifyingResults })).toEqual(true)
      })

      // The ranking period of a trial that names none starts on 18.8.2023, for the priority as for the
      // ranking (`rules_ch.ts`): a KVA won before that day is an old one (KOE-1548). The day of a stored
      // KVA is read from any form it was stored in.
      it.each([
        { date: '2023-08-17' as const, expected: true },
        { date: '2023-08-18' as const, expected: false },
        { date: legacyDayValue('2023-08-16T21:00:00.000Z'), expected: true },
        { date: legacyDayValue('2023-08-17T21:00:00.000Z'), expected: false },
      ])('reads a FI KVA-B of $date as won before the period: $expected', ({ date, expected }) => {
        const qualifyingResults: JsonQualifyingResult[] = JSON.parse(
          JSON.stringify([NOME_B_VOI1, NOME_B_VOI1, { ...NOME_B_KVA_NEW, date }])
        )

        expect(hasPriority({ eventType: 'NOME-B SM' }, { qualifyingResults })).toEqual(expected)
        expect(nomeBChQualificationStartDay(undefined)).toBe('2023-08-18')
      })

      it.each([
        { expected: '2025-02-01', qualificationStartDate: '2025-02-01' },
        { expected: '2025-02-01', qualificationStartDate: legacyDayValue('2025-01-31T22:00:00.000Z') },
        { expected: '2023-08-18', qualificationStartDate: undefined },
      ])('starts the period on $expected', ({ expected, qualificationStartDate }) => {
        expect(nomeBChQualificationStartDay(qualificationStartDate)).toBe(expected)
      })
    })
  })

  describe('meetsRestrictions', () => {
    const member = { owner: { membership: true } }
    const nonMember = { handler: { membership: false }, owner: { membership: false } }

    it('admits everyone when the event restricts nothing', () => {
      expect(meetsRestrictions({}, nonMember)).toEqual(true)
      expect(meetsRestrictions({ restrictions: [] }, nonMember)).toEqual(true)
    })

    it('ignores values the secretary cannot choose as a restriction', () => {
      expect(meetsRestrictions({ restrictions: [PRIORITY_INVITED, 'anything'] }, nonMember)).toEqual(true)
    })

    describe('members only', () => {
      const event = { restrictions: [PRIORITY_MEMBER] }

      it.each`
        owner    | handler  | ownerHandles | result
        ${false} | ${false} | ${false}     | ${false}
        ${true}  | ${false} | ${false}     | ${true}
        ${false} | ${true}  | ${false}     | ${true}
        ${false} | ${true}  | ${true}      | ${false}
        ${true}  | ${true}  | ${true}      | ${true}
      `(
        'is $result when owner membership is $owner, handler membership $handler and ownerHandles $ownerHandles',
        ({ owner, handler, ownerHandles, result }) => {
          expect(
            meetsRestrictions(event, {
              dog: { breedCode: '122' },
              handler: { membership: handler },
              owner: { membership: owner },
              ownerHandles,
            })
          ).toEqual(result)
        }
      )
    })

    describe('named breeds only', () => {
      it.each(PRIORIZED_BREED_CODES)('admits breed %p and nothing else', (breedCode) => {
        expect(meetsRestrictions({ restrictions: [breedCode] }, { ...member, dog: { breedCode } })).toEqual(true)
        expect(meetsRestrictions({ restrictions: [breedCode] }, { ...nonMember, dog: { breedCode } })).toEqual(true)
        expect(meetsRestrictions({ restrictions: [breedCode] }, { ...member, dog: { breedCode: '1' } })).toEqual(false)
        expect(meetsRestrictions({ restrictions: [breedCode] }, { ...member, dog: {} })).toEqual(false)
        expect(meetsRestrictions({ restrictions: [breedCode] }, member)).toEqual(false)
      })
    })

    describe('members or named breeds', () => {
      const event = { restrictions: [PRIORITY_MEMBER, '122'] }

      it('admits a member with a dog of another breed', () => {
        expect(meetsRestrictions(event, { ...member, dog: { breedCode: '111' } })).toEqual(true)
      })

      it('admits a non-member with a dog of a named breed', () => {
        expect(meetsRestrictions(event, { ...nonMember, dog: { breedCode: '122' } })).toEqual(true)
      })

      it('keeps out a non-member with a dog of another breed', () => {
        expect(meetsRestrictions(event, { ...nonMember, dog: { breedCode: '111' } })).toEqual(false)
      })
    })
  })

  describe('priorityDescriptionKey', () => {
    it('should return undefined when nobody is priorized', () => {
      expect(priorityDescriptionKey({}, {})).toBeUndefined()
    })

    describe('membership priority', () => {
      const event = { priority: [PRIORITY_MEMBER] }

      it.each`
        owner    | handler  | result
        ${false} | ${false} | ${undefined}
        ${true}  | ${false} | ${PRIORITY_MEMBER}
        ${false} | ${true}  | ${PRIORITY_MEMBER}
        ${true}  | ${true}  | ${PRIORITY_MEMBER}
      `(
        'should return $result when owner membersio is $owner and a separate handler membership is $handler',
        ({ owner, handler, result }) => {
          expect(
            priorityDescriptionKey(event, {
              dog: {},
              handler: {
                membership: handler,
              },
              owner: {
                membership: owner,
              },
              ownerHandles: false,
              priorityByInvitation: true,
            })
          ).toEqual(result)
        }
      )
    })

    describe('priority by invitation', () => {
      const event = { priority: [PRIORITY_INVITED] }
      it('should return "invited" when invited', () => {
        expect(priorityDescriptionKey(event, { priorityByInvitation: true })).toEqual(PRIORITY_INVITED)
      })
      it('should return undefined when not invited', () => {
        expect(priorityDescriptionKey(event, { priorityByInvitation: false })).toBeUndefined()
        expect(priorityDescriptionKey(event, {})).toBeUndefined()
      })
    })

    describe('breed priority', () => {
      it.each(PRIORIZED_BREED_CODES)('should work for breedCode %p', (breedCode) => {
        expect(priorityDescriptionKey({ priority: [breedCode] }, { dog: { breedCode } })).toEqual('breed')
        expect(priorityDescriptionKey({ priority: [...PRIORIZED_BREED_CODES] }, { dog: { breedCode } })).toEqual(
          'breed'
        )

        expect(priorityDescriptionKey({ priority: [breedCode] }, { dog: { breedCode: '1' } })).toBeUndefined()
        expect(priorityDescriptionKey({ priority: [breedCode] }, {})).toBeUndefined()
      })
    })

    describe('NOME-B SM priority', () => {
      const NOME_B_VOI1: Readonly<QualifyingResult> = {
        class: 'VOI',
        date: '2024-06-06' as const,
        judge: 'Some One',
        location: 'Somewhere',
        official: false,
        result: 'VOI1',
        type: 'NOME-B',
      }
      const NOME_B_VOI2: Readonly<QualifyingResult> = {
        ...NOME_B_VOI1,
        result: 'VOI2',
      }
      const NOME_B_KVA_NEW: Readonly<QualifyingResult> = {
        ...NOME_B_VOI1,
        result: 'FI KVA-B',
      }
      const NOME_B_KVA_OLD: Readonly<QualifyingResult> = {
        ...NOME_B_KVA_NEW,
        date: '2023-06-06' as const,
      }
      it.each<Array<QualifyingResult> | Array<JsonQualifyingResult>>([
        [],
        [NOME_B_VOI1],
        [NOME_B_VOI1, NOME_B_VOI1],
        [NOME_B_VOI1, NOME_B_VOI1, NOME_B_VOI2],
        [NOME_B_VOI1, NOME_B_VOI1, NOME_B_KVA_NEW],
        JSON.parse(JSON.stringify([NOME_B_VOI1, NOME_B_VOI1, NOME_B_KVA_NEW])),
      ])('should return undefined when not prirized', (...qualifyingResults) => {
        expect(priorityDescriptionKey({ eventType: 'NOME-B SM' }, { qualifyingResults })).toBeUndefined()
      })

      it('should return "b-sm.3" with 3xVOI1', () => {
        expect(
          priorityDescriptionKey(
            { eventType: 'NOME-B SM' },
            { qualifyingResults: [NOME_B_VOI1, NOME_B_VOI1, NOME_B_VOI1] }
          )
        ).toEqual('b-sm.3')
      })

      it('should return "b-sm.2" with 2xVOI1 + KVA', () => {
        expect(
          priorityDescriptionKey(
            { eventType: 'NOME-B SM' },
            { qualifyingResults: [NOME_B_VOI1, NOME_B_VOI1, NOME_B_KVA_OLD] }
          )
        ).toEqual('b-sm.2')
      })
    })
  })

  describe('registrationSort', () => {
    const byDayClassTimeAndNumber = registrationSort(compareRegistrationClasses)

    it('sorts hydrated registrations and leaves reserves last', () => {
      const firstDate = '2026-08-08' as const
      const secondDate = '2026-08-09' as const
      const regs: Array<SortableRegistration & { id: string }> = [
        { class: 'AVO', eventType: 'NOME-B', group: { key: 'reserve', number: 1 }, id: 'reserve' },
        {
          class: 'ALO',
          eventType: 'NOME-B',
          group: { date: firstDate, key: 'first-ip', number: 2, time: 'ip' },
          id: 'first-ip-2',
        },
        {
          class: 'ALO',
          eventType: 'NOME-B',
          group: { date: firstDate, key: 'first-ap', number: 3, time: 'ap' },
          id: 'first-ap-3',
        },
        {
          class: 'ALO',
          eventType: 'NOME-B',
          group: { date: firstDate, key: 'first-ap', number: 1, time: 'ap' },
          id: 'first-ap-1',
        },
        {
          class: 'AVO',
          eventType: 'NOME-B',
          group: { date: firstDate, key: 'first-ap', number: 4, time: 'ap' },
          id: 'first-avo',
        },
        {
          class: 'ALO',
          eventType: 'NOME-B',
          group: { date: secondDate, key: 'second-ap', number: 5, time: 'ap' },
          id: 'second',
        },
      ]

      regs.sort(byDayClassTimeAndNumber)

      expect(regs.map(({ id }) => id)).toEqual([
        'first-ap-1',
        'first-ap-3',
        'first-ip-2',
        'first-avo',
        'second',
        'reserve',
      ])
    })

    // KOE-1547: an event's rows may hold one day in two forms until the migration has run: the key,
    // and the instant its Finnish day starts at. The day decides, then the class, time and number.
    it('sorts one day held as a key and as an instant as the same day', () => {
      const regs: Array<SortableRegistration & { id: string }> = [
        {
          class: 'AVO',
          group: { key: 'g', number: 1, time: 'ap' },
          id: 'avo-instant',
          startGroup: { date: legacyDayValue('2026-05-31T21:00:00.000Z'), key: 'g', number: 1, time: 'ap' },
        },
        {
          class: 'ALO',
          group: { key: 'g', number: 2, time: 'ap' },
          id: 'alo-key',
          startGroup: { date: '2026-06-01', key: 'g', number: 2, time: 'ap' },
        },
        {
          class: 'ALO',
          group: { key: 'g', number: 3, time: 'ap' },
          id: 'alo-next-day',
          startGroup: { date: legacyDayValue('2026-06-01T21:00:00.000Z'), key: 'g', number: 3, time: 'ap' },
        },
      ]

      regs.sort(byDayClassTimeAndNumber)

      expect(regs.map(({ id }) => id)).toEqual(['alo-key', 'avo-instant', 'alo-next-day'])
    })

    it('uses the whole-day group when time is missing', () => {
      expect(getRegistrationGroupTime({ group: { key: 'reserve', number: 1 } })).toBe('kp')
    })

    it('should sort registrations properly', () => {
      const regs: SortableRegistration[] = [
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 19, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 20, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 23.5, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 22, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 23, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 24, time: 'ip' } },
      ]
      regs.sort(byDayClassTimeAndNumber)
      expect(regs.map((r) => r.group?.number)).toEqual([19, 20, 22, 23, 23.5, 24])
    })

    it('should value null and undefined class the same as missing class', () => {
      const regs2: SortableRegistration[] = [
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 19, time: 'ip' } },
        {
          class: undefined,
          group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 20, time: 'ip' },
        },
        {
          class: null,
          group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 23.5, time: 'ip' },
        },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 22, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 23, time: 'ip' } },
        { group: { date: legacyDayValue('2024-08-02T21:00:00.000Z'), key: '2024-08-02-ip', number: 24, time: 'ip' } },
      ]
      regs2.sort(byDayClassTimeAndNumber)
      expect(regs2.map((r) => r.group?.number)).toEqual([19, 20, 22, 23, 23.5, 24])
    })
  })

  describe('getRegistrationNumberingGroupKey', () => {
    const nomeB = { eventType: 'NOME-B' }
    const nou = { eventType: 'NOU' }

    it('should return cancelled for class or eventType', () => {
      expect(getRegistrationNumberingGroupKey({ cancelled: true, class: 'AVO' }, nomeB)).toEqual('cancelled-AVO')
      expect(getRegistrationNumberingGroupKey({ cancelled: true }, nou)).toEqual('cancelled-NOU')
    })

    it('should return participants if group has date', () => {
      expect(
        getRegistrationNumberingGroupKey({ class: 'AVO', group: { date: '2026-08-15', key: 'test', number: 1 } }, nomeB)
      ).toEqual('participants')
    })

    it('should return reserve for rest', () => {
      expect(getRegistrationNumberingGroupKey({ class: 'AVO', group: { key: 'test', number: 1 } }, nomeB)).toEqual(
        'reserve-AVO'
      )
      expect(getRegistrationNumberingGroupKey({ group: { key: 'test', number: 1 } }, nou)).toEqual('reserve-NOU')
      expect(getRegistrationNumberingGroupKey({}, nou)).toEqual('reserve-NOU')
    })

    it.each(['NOWT', 'NOWT SM'])('numbers the reserves of a %s trial across its classes', (eventType) => {
      // The WT reserve list belongs to the trial, not the class (KOE-912), so every class shares
      // one numbering group and the position a dog is told counts the whole trial.
      expect(getRegistrationNumberingGroupKey({ class: 'ALO' }, { eventType })).toEqual('reserve')
      expect(getRegistrationNumberingGroupKey({ class: 'VOI' }, { eventType })).toEqual('reserve')
    })

    // KOE-1718: an unofficial trial that follows NOWT has NOWT's reserve list, and a classless one is keyed
    // by the type it follows.
    it('numbers the reserves by the official type an unofficial trial follows', () => {
      expect(
        getRegistrationNumberingGroupKey({ class: 'ALO' }, { eventType: 'WT-harjoitus', officialFormat: 'NOWT' })
      ).toEqual('reserve')
      expect(getRegistrationNumberingGroupKey({ class: 'ALO' }, { eventType: 'WT-harjoitus' })).toEqual('reserve-ALO')
      expect(getRegistrationNumberingGroupKey({}, { eventType: 'NOU-harjoitus', officialFormat: 'NOU' })).toEqual(
        'reserve-NOU'
      )
    })

    it("still numbers a WT trial's cancelled entries by class", () => {
      expect(getRegistrationNumberingGroupKey({ cancelled: true, class: 'ALO' }, { eventType: 'NOWT' })).toEqual(
        'cancelled-ALO'
      )
    })
  })

  describe('getRegistrationGroupKey', () => {
    it('should returen cancelled if the registration is cancelled', () => {
      expect(getRegistrationGroupKey({ cancelled: true })).toEqual(GROUP_KEY_CANCELLED)
    })

    it('should return the group.key for non-cancelled registration', () => {
      expect(getRegistrationGroupKey({ group: { key: 'test' } })).toEqual('test')
    })

    it('should default to reserver', () => {
      expect(getRegistrationGroupKey({})).toEqual(GROUP_KEY_RESERVE)
    })

    describe('a start stored with another spelling of its day (KOE-1541)', () => {
      const midnight = legacyDayValue('2026-08-14T21:00:00.000Z') // 15.8. 00:00 in Helsinki

      it.each([
        ['an ISO string', midnight],
        ['a bare day', '2026-08-15' as const],
      ])('names the group by the Helsinki day when the date is %s', (_name, date) => {
        expect(getRegistrationGroupKey({ group: { date, key: '2026-08-14-ap', time: 'ap' } })).toEqual('2026-08-15-ap')
      })

      it.each([
        ['winter time', '2026-12-14T22:00:00.000Z', '2026-12-15-ap'],
        ['the turn of the year', '2026-12-31T22:00:00.000Z', '2027-01-01-ap'],
      ])('names the group by the Helsinki day in %s', (_name, date, expected) => {
        expect(
          getRegistrationGroupKey({ group: { date: legacyDayValue(date), key: 'utc-spelling', time: 'ap' } })
        ).toEqual(expected)
      })

      it.each([
        ['no time', { date: midnight, key: 'stored' }],
        ['no date', { key: 'stored', time: 'ap' as const }],
        ['an unreadable date', { date: legacyDayValue('not a date'), key: 'stored', time: 'ap' as const }],
        ['an empty date', { date: legacyDayValue(''), key: 'stored', time: 'ap' as const }],
        ['the reserve key', { date: midnight, key: GROUP_KEY_RESERVE, time: 'ap' as const }],
        ['the cancelled key', { date: midnight, key: GROUP_KEY_CANCELLED, time: 'ap' as const }],
      ])('keeps the stored key with %s', (_name, group) => {
        expect(getRegistrationGroupKey({ group })).toEqual(group.key)
      })

      it('puts a cancelled entry in the cancelled group whatever its key says', () => {
        expect(
          getRegistrationGroupKey({ cancelled: true, group: { date: midnight, key: '2026-08-14-ap', time: 'ap' } })
        ).toEqual(GROUP_KEY_CANCELLED)
      })
    })
  })

  describe('isStarter on a stats projection of the group key alone (KOE-1541)', () => {
    // The stats rebuild projects only `#group.#key`: no date and no time, so the stored key decides
    it.each([
      ['a participant key', { group: { key: '2026-08-14-ap' } }, true],
      ['the reserve key', { group: { key: GROUP_KEY_RESERVE } }, false],
      ['the cancelled key', { group: { key: GROUP_KEY_CANCELLED } }, false],
      ['no group', {}, false],
    ])('for %s', (_name, registration, expected) => {
      expect(isStarter(registration)).toBe(expected)
    })
  })

  describe('isKeyRespelling', () => {
    const utc = {
      date: legacyDayValue('2026-08-14T21:00:00.000Z'),
      key: '2026-08-14-ap',
      number: 2,
      time: 'ap' as const,
    }

    it('is true for the same day, time and number under the Helsinki key', () => {
      expect(isKeyRespelling(utc, { ...utc, key: '2026-08-15-ap' })).toBe(true)
    })

    it.each([
      ['another number', { ...utc, key: '2026-08-15-ap', number: 3 }],
      ['another time', { ...utc, key: '2026-08-15-ip', time: 'ip' as const }],
      ['another day', { ...utc, date: legacyDayValue('2026-08-15T21:00:00.000Z'), key: '2026-08-16-ap' }],
      ['the same key', utc],
      ['the reserve list', { key: GROUP_KEY_RESERVE, number: 2 }],
    ])('is false for %s', (_name, group) => {
      expect(isKeyRespelling(utc, group)).toBe(false)
    })

    it('is false without a previous or a new group', () => {
      expect(isKeyRespelling(undefined, utc)).toBe(false)
      expect(isKeyRespelling(utc, undefined)).toBe(false)
    })
  })

  describe('isScorableRegistration', () => {
    it('should accept a dog that was given a place', () => {
      expect(isScorableRegistration({ group: { key: 'ALO-AP', number: 1 } })).toBe(true)
    })

    it('should reject a reserve, who never ran', () => {
      expect(isScorableRegistration({ group: { key: GROUP_KEY_RESERVE, number: 1 } })).toBe(false)
      // No group at all is the reserve case too, before anyone has been picked.
      expect(isScorableRegistration({})).toBe(false)
    })

    it('should reject a cancelled entry, however its group still reads', () => {
      expect(isScorableRegistration({ cancelled: true, group: { key: GROUP_KEY_CANCELLED, number: 1 } })).toBe(false)
      // A dog cancelled after being placed keeps the group it was placed in; the flag is what counts.
      expect(isScorableRegistration({ cancelled: true, group: { key: 'ALO-AP', number: 1 } })).toBe(false)
    })
  })

  describe('isStarter', () => {
    it.each([
      ['a placed entry', { group: { key: 'ALO-AP', number: 1 } }, true],
      ['a reserve', { group: { key: GROUP_KEY_RESERVE, number: 1 } }, false],
      ['an entry without a group', {}, false],
      ['a cancelled entry', { cancelled: true, group: { key: GROUP_KEY_CANCELLED, number: 1 } }, false],
      ['an entry cancelled after it was placed', { cancelled: true, group: { key: 'ALO-AP', number: 1 } }, false],
    ])('%s', (_label, registration, expected) => {
      expect(isStarter(registration)).toBe(expected)
    })
  })

  describe('canRefund', () => {
    it('should return false if registration is not paid', () => {
      expect(canRefund({})).toEqual(false)
      expect(canRefund({ cancelled: true })).toEqual(false)
      expect(canRefund({ cancelled: true, group: { key: 'cancelled', number: 1 } })).toEqual(false)
    })
    it('should return false if fully refunded', () => {
      expect(canRefund({ cancelled: true, paidAmount: 10, refundAmount: 10 })).toEqual(false)
      expect(canRefund({ cancelled: true, paidAmount: 10, refundAmount: 5, refundHandlingCost: 5 })).toEqual(false)
      expect(canRefund({ paidAmount: 10, refundAmount: 10 })).toEqual(false)
      expect(canRefund({ paidAmount: 10, refundAmount: 20 })).toEqual(false)
    })
    it('should return true if not fully refunded and in reserve or cancelled', () => {
      expect(canRefund({ paidAmount: 10 })).toEqual(true)
      expect(canRefund({ cancelled: true, paidAmount: 10 })).toEqual(true)
      expect(canRefund({ cancelled: true, paidAmount: 10, refundAmount: 9 })).toEqual(true)
      expect(canRefund({ group: { key: 'reserve', number: 5 }, paidAmount: 1 })).toEqual(true)
      expect(canRefund({ group: { key: 'cancelled', number: 5 }, paidAmount: 2 })).toEqual(true)
    })
    it('should return false for participant groups', () => {
      expect(canRefund({ group: { key: 'testing', number: 1 }, paidAmount: 1 })).toEqual(false)
    })
  })

  describe('hasRefundableBalance', () => {
    it('is what canRefund reads without the group: money still with the organizer', () => {
      expect(hasRefundableBalance({ paidAmount: 10 })).toBe(true)
      expect(hasRefundableBalance({ paidAmount: 10, refundAmount: 4, refundHandlingCost: 5 })).toBe(true)
      expect(hasRefundableBalance({ paidAmount: 10, refundAmount: 5, refundHandlingCost: 5 })).toBe(false)
      expect(hasRefundableBalance({})).toBe(false)
    })

    // KOE-1526 review: in cents, as the balance counts, so float sums do not leave a ghost cent.
    it('compares in cents, so a payment refunded less a fee to the cent has nothing left', () => {
      const returned = { paidAmount: 10.05, refundAmount: 9.85, refundHandlingCost: 0.2 }
      expect(hasRefundableBalance(returned)).toBe(false)
      expect(canRefund({ ...returned, group: { key: 'reserve', number: 1 } })).toBe(false)
    })
  })

  describe('getRegistrationEmails', () => {
    const registration = {
      handler: { email: 'handler@example.com' },
      owner: { email: 'owner@example.com' },
      ownerHandles: false,
      payer: { email: 'payer@example.com' },
    }

    it('goes to the handler and the owners', () => {
      expect(getRegistrationEmails(registration)).toEqual(['handler@example.com', 'owner@example.com'])
      expect(getRegistrationEmails(registration, 'message')).toEqual(['handler@example.com', 'owner@example.com'])
    })

    it('reaches the payer too with a payment request (KOE-722)', () => {
      expect(isPayerTemplate('payment-request')).toBe(true)
      expect(getRegistrationEmails(registration, 'payment-request')).toEqual([
        'handler@example.com',
        'owner@example.com',
        'payer@example.com',
      ])
    })

    it('does not name a payer who is already an owner twice', () => {
      expect(
        getRegistrationEmails({ ...registration, payer: { email: 'owner@example.com' } }, 'payment-request')
      ).toEqual(['handler@example.com', 'owner@example.com'])
    })
  })

  describe('isRegistrationClass', () => {
    it('should return true for valid registration classes', () => {
      expect(isRegistrationClass('ALO')).toBe(true)
      expect(isRegistrationClass('AVO')).toBe(true)
      expect(isRegistrationClass('VOI')).toBe(true)
    })

    it('should return false for invalid registration classes', () => {
      expect(isRegistrationClass('INVALID')).toBe(false)
      expect(isRegistrationClass('')).toBe(false)
      expect(isRegistrationClass(null)).toBe(false)
      expect(isRegistrationClass(undefined)).toBe(false)
    })

    // KOE-674: an event's class is a key, an own code among them; the official paths take only ALO, AVO, VOI.
    it('narrows a class key to an official class, and an own code to none', () => {
      const derby: EventClass = { class: 'DERBY', date: '2026-08-01' }
      const official = (eventClass: RegistrationClass) => eventClass
      const keys: ClassKey[] = [derby.class, 'AVO']

      // @ts-expect-error an own code is no official class
      official(derby.class)
      expect(keys.filter(isRegistrationClass).map(official)).toEqual(['AVO'])
    })
  })

  describe('resolveOwnerSelection', () => {
    const owners = [
      { key: 'owner-1', name: 'First' },
      { key: 'owner-2', name: 'Second' },
    ]
    const legacy = { name: 'Legacy' }

    it('resolves no one when someone else is selected', () => {
      expect(resolveOwnerSelection(owners, legacy, false)).toBeUndefined()
    })

    it('resolves an unset selection to the first owner, as the form shows it (KOE-1598)', () => {
      expect(resolveOwnerSelection(owners, legacy, undefined)).toBe(owners[0])
      expect(resolveOwnerSelection(owners, legacy, null)).toBe(owners[0])
      expect(resolveOwnerSelection(undefined, legacy, undefined)).toBe(legacy)
    })

    it('resolves a legacy boolean to the first owner, falling back to the legacy owner', () => {
      expect(resolveOwnerSelection(owners, legacy, true)).toBe(owners[0])
      expect(resolveOwnerSelection(undefined, legacy, true)).toBe(legacy)
    })

    it('resolves a key to the owner it names', () => {
      expect(resolveOwnerSelection(owners, legacy, 'owner-2')).toBe(owners[1])
    })

    it('resolves a key matching no owner to no one, rather than the legacy owner', () => {
      expect(resolveOwnerSelection(owners, legacy, 'gone')).toBeUndefined()
    })

    it('resolves a key against the legacy owner when there is no owner list', () => {
      expect(resolveOwnerSelection(undefined, legacy, 'owner-1')).toBe(legacy)
      expect(resolveOwnerSelection([], legacy, 'owner-1')).toBe(legacy)
    })
  })

  describe('getOwnerRole', () => {
    const owners = [
      { key: 'owner-1', name: 'First' },
      { key: 'owner-2', name: 'Second' },
    ]

    it('names the selected owners as the one who handles and the one who pays', () => {
      const reg = { ownerHandles: 'owner-2', ownerPays: 'owner-1', owners }

      expect(getOwnerRole(reg, 'owner-2')).toEqual('handles')
      expect(getOwnerRole(reg, 'owner-1')).toEqual('pays')
    })

    it('gives the first owner both roles for a legacy boolean selection', () => {
      const reg = { ownerHandles: true, ownerPays: true, owners }

      expect(getOwnerRole(reg, 'owner-1')).toEqual('handles')
      expect(getOwnerRole(reg, 'owner-2')).toEqual('none')
    })

    it('defaults an unset selection to the first owner, as the form does', () => {
      expect(getOwnerRole({ owners }, 'owner-1')).toEqual('handles')
    })

    it('gives a co-owner who neither handles nor pays no role at all', () => {
      const reg = { ownerHandles: 'owner-1', ownerPays: 'owner-1', owners }

      expect(getOwnerRole(reg, 'owner-2')).toEqual('none')
    })

    it('leaves every owner roleless when someone else handles and pays', () => {
      const reg = { ownerHandles: false, ownerPays: false, owners }

      expect(getOwnerRole(reg, 'owner-1')).toEqual('none')
      expect(getOwnerRole(reg, 'owner-2')).toEqual('none')
    })

    it('keys a legacy single owner by position', () => {
      expect(getOwnerRole({ owner: { name: 'Legacy' }, ownerHandles: true }, 'owner-1')).toEqual('handles')
    })

    it('gives no role to an owner without a key, rather than matching an unresolved selection', () => {
      expect(getOwnerRole({ ownerHandles: false, owners }, undefined)).toEqual('none')
    })
  })

  describe('resolveOwnerPerson', () => {
    it('drops the client-only owner key', () => {
      const owners = [{ email: 'first@example.com', key: 'owner-1', membership: false, name: 'First' }]

      expect(resolveOwnerPerson(owners, undefined, 'owner-1')).toEqual({
        email: 'first@example.com',
        membership: false,
        name: 'First',
      })
    })
  })

  // KOE-1598: an unset selection is the first owner for every reader, as the form shows it.
  describe('an unset owner selection', () => {
    const owner = { email: 'owner@example.com', membership: false, name: 'Owner' }
    const handler = { email: 'handler@example.com', membership: true, name: 'Handler' }
    const payer = { email: 'payer@example.com', name: 'Payer' }

    it('names the owner as the handling and the paying person', () => {
      expect(getHandlingPerson({ handler, owner })).toBe(owner)
      expect(getPayingPerson({ owner, payer })).toBe(owner)
      expect(getHandlingPerson({ handler, owner, ownerHandles: false })).toBe(handler)
    })

    it('is not someone else; only false is', () => {
      expect(selectsSomeoneElse(undefined)).toBe(false)
      expect(selectsSomeoneElse(null)).toBe(false)
      expect(selectsSomeoneElse(true)).toBe(false)
      expect(selectsSomeoneElse('owner-2')).toBe(false)
      expect(selectsSomeoneElse(false)).toBe(true)
    })

    it('mirrors the owner into handler and payer for saving', () => {
      const registration = { ...registrationWithStaticDates, handler, owner, owners: undefined, payer }
      delete registration.ownerHandles
      delete registration.ownerPays

      const saved = withRegistrationOverrides(registration)

      expect(saved.handler).toEqual(owner)
      expect(saved.payer).toEqual(owner)
    })

    it('mails the owner, not a stored handler', () => {
      expect(getRegistrationEmails({ handler, owner })).toEqual(['owner@example.com'])
    })
  })

  describe('isMember', () => {
    it('should return true when owner has membership and ownerHandles is false', () => {
      expect(isMember({ owner: { membership: true }, ownerHandles: false })).toBe(true)
    })

    it('should return true when handler has membership and ownerHandles is false', () => {
      expect(isMember({ handler: { membership: true }, ownerHandles: false })).toBe(true)
    })

    it('should return true when owner has membership and ownerHandles is undefined', () => {
      expect(isMember({ owner: { membership: true } })).toBe(true)
    })

    it('should return false when only the stored handler has membership and ownerHandles is undefined', () => {
      // KOE-1598: an unset selection is the owner handling, so the stored handler is not counted.
      expect(isMember({ handler: { membership: true } })).toBe(false)
      expect(isMember({ handler: { membership: true }, owner: { membership: false } })).toBe(false)
    })

    it('should return true when owner has membership regardless of ownerHandles value', () => {
      expect(isMember({ owner: { membership: true }, ownerHandles: true })).toBe(true)
    })

    it('should return false when handler has membership but ownerHandles is true', () => {
      expect(isMember({ handler: { membership: true }, owner: { membership: false }, ownerHandles: true })).toBe(false)
    })

    it('should return false when neither owner nor handler has membership', () => {
      expect(isMember({ handler: { membership: false }, owner: { membership: false } })).toBe(false)
      expect(isMember({})).toBe(false)
    })

    it('should return false when registration is undefined', () => {
      expect(isMember(undefined)).toBe(false)
    })
  })

  describe('handlingPersonIsMember', () => {
    // KOE-1599: when an owner handles, the stored handler is only a copy of that owner, so the
    // owner's membership is what the views show for the handler, as isMember and hasPriority read it.
    it('reads the owner, not the stored copy, when an unset selection means the owner handles', () => {
      expect(handlingPersonIsMember({ handler: { membership: true }, owner: { membership: false } })).toBe(false)
    })

    it('reads the owner, not the stored copy, when the owner handles', () => {
      expect(
        handlingPersonIsMember({ handler: { membership: true }, owner: { membership: false }, ownerHandles: true })
      ).toBe(false)
    })

    it('is true when a member owner handles', () => {
      expect(
        handlingPersonIsMember({ handler: { membership: false }, owner: { membership: true }, ownerHandles: true })
      ).toBe(true)
    })

    it("reads the separate handler's own membership when someone else handles", () => {
      expect(
        handlingPersonIsMember({ handler: { membership: true }, owner: { membership: false }, ownerHandles: false })
      ).toBe(true)
      expect(
        handlingPersonIsMember({ handler: { membership: false }, owner: { membership: true }, ownerHandles: false })
      ).toBe(false)
    })

    it('reads the owner the key selects among several owners', () => {
      const owners = [
        { key: 'a', membership: false },
        { key: 'b', membership: true },
      ]
      expect(handlingPersonIsMember({ handler: { membership: false }, ownerHandles: 'b', owners })).toBe(true)
      expect(handlingPersonIsMember({ handler: { membership: true }, ownerHandles: 'a', owners })).toBe(false)
    })

    it('is false when registration is undefined', () => {
      expect(handlingPersonIsMember(undefined)).toBe(false)
    })
  })

  describe('isPredefinedReason', () => {
    it('should return true for predefined reasons', () => {
      expect(isPredefinedReason('dog-heat')).toBe(true)
      expect(isPredefinedReason('handler-sick')).toBe(true)
      expect(isPredefinedReason('dog-sick')).toBe(true)
      expect(isPredefinedReason('gdpr')).toBe(true)
    })

    it('should return false for non-predefined reasons', () => {
      expect(isPredefinedReason('other')).toBe(false)
      expect(isPredefinedReason('')).toBe(false)
      expect(isPredefinedReason(undefined)).toBe(false)
    })
  })

  describe('getRegistrationEmailTemplateData', () => {
    // A branded TFunction cannot be satisfied by a plain function, so this follows the repo idiom
    // of converting a simple stand-in.
    const t = (() => 'translated-text') as TFunction

    // The template data tests feed deliberately minimal registrations and events; the deep-partial
    // fixtures convert to the full json shapes at these two named boundaries.
    const asJsonRegistration = (reg: DeepPartial<JsonRegistration>) => reg as JsonRegistration
    const asJsonEvent = (event: DeepPartial<JsonConfirmedEvent>) => event as JsonConfirmedEvent

    it('should return an object with the expected structure', () => {
      const registration = asJsonRegistration({
        cancelReason: 'dog-sick',
        dates: [{ date: '2024-08-01' as const, time: 'ap' }],
        dog: { breedCode: '123' },
        eventId: 'event1',
        group: { date: '2024-08-01' as const, key: 'group1', number: 5, time: 'ap' },
        id: 'reg1',
        qualifyingResults: [{ date: '2024-07-01' as const, result: 'VOI1' }],
        reserve: 'ANY',
      })

      const confirmedEvent = asJsonEvent({
        endDate: '2024-08-02' as const,
        invitationAttachment: 'event-attachment',
        invitationAttachments: { ALO: 'alo-attachment' },
        startDate: '2024-08-01' as const,
      })

      const origin = 'https://example.com'
      const context = 'confirm'
      const text = 'Additional text'

      const result = getRegistrationEmailTemplateData(registration, confirmedEvent, origin, context, text, t)

      // Check that the result has the expected structure
      expect(result).toHaveProperty('subject')
      expect(result).toHaveProperty('title')
      expect(result).toHaveProperty('dogBreed')
      expect(result).toHaveProperty('link')
      expect(result).toHaveProperty('paymentLink')
      expect(result).toHaveProperty('event')
      expect(result).toHaveProperty('eventDate')
      expect(result).toHaveProperty('invitationLink')
      expect(result).toHaveProperty('qualifyingResults')
      expect(result).toHaveProperty('reg')
      expect(result).toHaveProperty('regDates')
      expect(result).toHaveProperty('reserveText')
      expect(result).toHaveProperty('groupDate')
      expect(result).toHaveProperty('groupTime')
      expect(result).toHaveProperty('groupNumber')
      expect(result).toHaveProperty('text')
      expect(result).toHaveProperty('origin')
      expect(result).toHaveProperty('cancelReason')
      expect(result).toHaveProperty('delayedPayment')

      // Check specific values that don't depend on the t function
      expect(result.link).toBe('https://example.com/r/event1/reg1')
      expect(result.paymentLink).toBe('https://example.com/p/event1/reg1')
      // The money fields wait for a balance the caller has worked out; without one they read empty.
      expect(result.paymentCost).toBe('')
      expect(result.paymentDue).toBe('')
      expect(result.paymentPaid).toBe('')
      expect(result.invitationLink).toBe('https://example.com/r/event1/reg1/invitation')
      expect(result.event).toEqual({ ...confirmedEvent, invitationAttachment: 'event-attachment' })
      expect(result.reg).toBe(registration)
      expect(result.text).toBe('Additional text')
      expect(result.origin).toBe('https://example.com')
      expect(result.groupNumber).toBe(5)
    })

    // KOE-674: an own class reaches the registrant by its name in their language; the code is for links.
    it.each([
      ['en', 'Derby (open)'],
      ['fi', 'Derby'],
    ] as const)('names an own class in the email in the registrant language %s', (language, expected) => {
      const registration = asJsonRegistration({
        class: 'DERBY',
        dates: [],
        dog: {},
        eventId: 'event1',
        id: 'reg1',
        language,
        qualifyingResults: [],
      })
      const confirmedEvent = asJsonEvent({
        endDate: '2024-08-02' as const,
        eventType: 'WT-harjoitus',
        ownClasses: [{ code: 'DERBY', name: { en: 'Derby (open)', fi: 'Derby' } }],
        startDate: '2024-08-01' as const,
      })

      const data = getRegistrationEmailTemplateData(registration, confirmedEvent, undefined, '', undefined, t)

      expect(data.reg.class).toBe(expected)
      // The registration itself keeps the code.
      expect(registration.class).toBe('DERBY')
    })

    it('leaves an official class as its code in the email', () => {
      const registration = asJsonRegistration({
        class: 'ALO',
        dates: [],
        dog: {},
        eventId: 'event1',
        id: 'reg1',
        language: 'en',
        qualifyingResults: [],
      })
      const confirmedEvent = asJsonEvent({ endDate: '2024-08-02' as const, startDate: '2024-08-01' as const })

      expect(
        getRegistrationEmailTemplateData(registration, confirmedEvent, undefined, '', undefined, t).reg.class
      ).toBe('ALO')
    })

    it('should give the entered dates as the group date of a dog not placed on a day (KOE-1458)', () => {
      const echo = ((key: string, options?: { date?: string }) =>
        options?.date ? `${key}:${options.date}` : key) as unknown as TFunction
      const registration = asJsonRegistration({
        dates: [{ date: '2024-08-01' as const, time: 'ap' }, { date: '2024-08-02' as const }],
        dog: {},
        eventId: 'event1',
        group: { key: 'reserve', number: 1 },
        id: 'reg1',
        qualifyingResults: [],
      })
      const confirmedEvent = asJsonEvent({ endDate: '2024-08-02' as const, startDate: '2024-08-01' as const })

      const placed = getRegistrationEmailTemplateData(
        { ...registration, group: { date: '2024-08-02' as const, key: 'group1', number: 1 } },
        confirmedEvent,
        undefined,
        '',
        undefined,
        echo
      )
      const unplaced = getRegistrationEmailTemplateData(registration, confirmedEvent, undefined, '', undefined, echo)
      const ungrouped = getRegistrationEmailTemplateData(
        { ...registration, group: undefined },
        confirmedEvent,
        undefined,
        '',
        undefined,
        echo
      )

      expect(placed.groupDate).toBe('dateFormat.wdshort:2024-08-02')
      expect(unplaced.groupDate).toBe(unplaced.regDates)
      expect(unplaced.groupDate).toBe('dateFormat.short:2024-08-01 registration.time.ap, dateFormat.short:2024-08-02')
      expect(ungrouped.groupDate).toBe(unplaced.regDates)
    })

    it('should use class-specific invitation attachment in template event data', () => {
      const registration = asJsonRegistration({
        class: 'ALO',
        dates: [],
        dog: {},
        eventId: 'event1',
        id: 'reg1',
        qualifyingResults: [],
      })
      const confirmedEvent = asJsonEvent({
        invitationAttachment: 'event-attachment',
        invitationAttachments: { ALO: 'alo-attachment' },
      })

      const result = getRegistrationEmailTemplateData(
        registration,
        confirmedEvent,
        'https://example.com',
        'invitation',
        '',
        t
      )

      expect(result.event.invitationAttachment).toBe('alo-attachment')
    })

    it('should use the event texts in the registrant language', () => {
      // KOE-1263: the name and additional info read in the registrant's language when translated.
      const registration = asJsonRegistration({
        dates: [],
        dog: {},
        eventId: 'event1',
        id: 'reg1',
        language: 'en',
        qualifyingResults: [],
      })
      const confirmedEvent = asJsonEvent({
        description: 'Lisätiedot',
        descriptions: { en: 'Additional info' },
        name: 'Nimi',
        names: { en: 'Name' },
      })

      const result = getRegistrationEmailTemplateData(
        registration,
        confirmedEvent,
        'https://example.com',
        'confirm',
        '',
        t
      )

      expect(result.event.name).toBe('Name')
      expect(result.event.description).toBe('Additional info')
    })

    it('should fall back to the Finnish event texts without translations', () => {
      const registration = asJsonRegistration({
        dates: [],
        dog: {},
        eventId: 'event1',
        id: 'reg1',
        language: 'en',
        qualifyingResults: [],
      })
      const confirmedEvent = asJsonEvent({ description: 'Lisätiedot', name: 'Nimi' })

      const result = getRegistrationEmailTemplateData(
        registration,
        confirmedEvent,
        'https://example.com',
        'confirm',
        '',
        t
      )

      expect(result.event.name).toBe('Nimi')
      expect(result.event.description).toBe('Lisätiedot')
    })

    it('should use previous group when provided', () => {
      const registration = asJsonRegistration({
        dates: [],
        dog: { breedCode: '123' },
        eventId: 'event1',
        group: { date: '2024-08-01' as const, key: 'group1', number: 5, time: 'ap' },
        id: 'reg1',
        qualifyingResults: [],
      })

      const previousGroup = { date: '2024-08-02' as const, key: 'group2', number: 10, time: 'ip' as const }

      const result = getRegistrationEmailTemplateData(
        registration,
        asJsonEvent({}),
        'https://example.com',
        'confirm',
        '',
        t,
        { previousGroup }
      )

      // Verify that the previous group's number is used
      expect(result.groupNumber).toBe(10)
    })

    // KOE-1762: always there, since SES refuses to render a template that prints a missing field.
    it.each([
      ['the team the entry names', { name: 'Golden Ring' }, 'Golden Ring'],
      ['empty for an entry without a team', undefined, ''],
    ])('gives the team name: %s', (_name, teamEntry, expected) => {
      const registration = asJsonRegistration({ dates: [], dog: {}, qualifyingResults: [], teamEntry })

      const result = getRegistrationEmailTemplateData(registration, asJsonEvent({}), undefined, '', undefined, t)

      expect(result).toHaveProperty('teamName', expected)
    })

    it('should handle missing data gracefully', () => {
      const registration = asJsonRegistration({
        dates: [],
        dog: {},
        eventId: 'event1',
        group: {},
        id: 'reg1',
        qualifyingResults: [],
      })

      // This should not throw an error
      const result = getRegistrationEmailTemplateData(registration, asJsonEvent({}), undefined, 'confirm', undefined, t)

      // Verify some default values
      expect(result.groupNumber).toBe('?')
    })
  })

  describe('invitation attachment helpers', () => {
    const event = {
      eventType: 'NOME-B',
      invitationAttachment: 'common-attachment',
      invitationAttachments: { ALO: 'alo-attachment' },
    }

    it('gets current class attachment for sending', () => {
      expect(getCurrentInvitationAttachment(event, { class: 'ALO', eventType: 'NOME-B' })).toBe('alo-attachment')
    })

    it('gets current common attachment when class attachment is missing', () => {
      expect(getCurrentInvitationAttachment(event, { class: 'AVO', eventType: 'NOME-B' })).toBe('common-attachment')
    })

    it('gets sent attachment for participant-facing invitation downloads', () => {
      expect(
        getSentInvitationAttachment(event, {
          class: 'ALO',
          eventType: 'NOME-B',
          invitationAttachmentSent: 'common-attachment',
          messagesSent: { invitation: true },
        })
      ).toBe('common-attachment')
    })

    it('falls back to current attachment when no invitation has been sent', () => {
      expect(getSentInvitationAttachment(event, { class: 'ALO', eventType: 'NOME-B' })).toBe('alo-attachment')
    })

    it.each([
      [{}, 'not-sent'],
      [{ invitationAttachmentSent: 'current', messagesSent: { invitation: true } }, 'unread'],
      [
        {
          invitationAttachmentRead: 'current',
          invitationAttachmentSent: 'current',
          messagesSent: { invitation: true },
        },
        'read-latest',
      ],
      [
        {
          invitationAttachmentRead: 'previous',
          invitationAttachmentSent: 'current',
          messagesSent: { invitation: true },
        },
        'read-previous',
      ],
      [
        {
          invitationAttachmentRead: 'current',
          messagesSent: { invitation: true },
        },
        'read-latest',
      ],
      [
        { invitationAttachmentSent: 'current', invitationRead: true, messagesSent: { invitation: true } },
        'read-latest',
      ],
    ] as const)('derives invitation read status from attachment receipts', (registration, expected) => {
      expect(getInvitationReadStatus(registration)).toBe(expected)
    })
  })

  describe('withoutSourceEventState (KOE-1564, KOE-1780)', () => {
    const event = { eventType: 'NOU', invitationAttachments: { ALO: 'copy-key' } }

    it('forgets every message and answer, and leaves the entry to be invited', () => {
      const registration: InvitationAttachmentRegistration = {
        class: 'ALO',
        eventType: 'NOU',
        invitationAttachmentRead: 'source-key',
        invitationAttachmentSent: 'source-key',
        invitationRead: true,
        messagesSent: { invitation: true, picked: true },
      }

      const copied = withoutSourceEventState(registration)

      expect(copied).toEqual({ class: 'ALO', eventType: 'NOU' })
      expect(registration.messagesSent).toEqual({ invitation: true, picked: true })
      expect(getInvitationReadStatus(copied)).toBe('not-sent')
      expect(shouldSendInvitationToRegistration(event, copied)).toBe(true)
      expect(getSentInvitationAttachment(event, copied)).toBe('copy-key')
    })

    it('forgets the open payments and refunds, and keeps what is paid and refunded', () => {
      const money = { paidAmount: 40, paymentStatus: 'SUCCESS', refundAmount: 10, refundStatus: 'SUCCESS' }

      expect(withoutSourceEventState({ ...money, openPayments: ['tx-1'], openRefunds: ['tx-2'] })).toEqual(money)
    })

    it('leaves an entry nothing has happened to as it is', () => {
      const registration: InvitationAttachmentRegistration = { class: 'ALO', eventType: 'NOU' }

      expect(withoutSourceEventState(registration)).toEqual(registration)
    })
  })

  describe('shouldSendInvitationToRegistration', () => {
    const event = {
      eventType: 'NOME-B',
      invitationAttachment: 'common-attachment',
      invitationAttachments: { ALO: 'alo-attachment' },
    }

    it('returns true when invitation has not been sent', () => {
      expect(shouldSendInvitationToRegistration(event, { class: 'ALO', eventType: 'NOME-B' })).toBe(true)
    })

    it('returns false when invitation has already been sent with the current class attachment', () => {
      expect(
        shouldSendInvitationToRegistration(event, {
          class: 'ALO',
          eventType: 'NOME-B',
          invitationAttachmentSent: 'alo-attachment',
          messagesSent: { invitation: true },
        })
      ).toBe(false)
    })

    it('returns false when invitation has already been sent with the current common attachment', () => {
      expect(
        shouldSendInvitationToRegistration(event, {
          class: 'AVO',
          eventType: 'NOME-B',
          invitationAttachmentSent: 'common-attachment',
          messagesSent: { invitation: true },
        })
      ).toBe(false)
    })

    it('returns true when invitation was sent with a different known attachment', () => {
      expect(
        shouldSendInvitationToRegistration(event, {
          class: 'ALO',
          eventType: 'NOME-B',
          invitationAttachmentSent: 'old-alo-attachment',
          messagesSent: { invitation: true },
        })
      ).toBe(true)
    })

    it('returns true when a class attachment exists but sent attachment key is missing', () => {
      expect(
        shouldSendInvitationToRegistration(event, {
          class: 'ALO',
          eventType: 'NOME-B',
          messagesSent: { invitation: true },
        })
      ).toBe(true)
    })

    it('does not treat missing sent attachment key as changed when only common attachment exists', () => {
      expect(
        shouldSendInvitationToRegistration(event, {
          class: 'AVO',
          eventType: 'NOME-B',
          messagesSent: { invitation: true },
        })
      ).toBe(false)
    })

    it('returns true when common attachment was sent and class attachment was added later', () => {
      expect(
        shouldSendInvitationToRegistration(event, {
          class: 'ALO',
          eventType: 'NOME-B',
          invitationAttachmentSent: 'common-attachment',
          messagesSent: { invitation: true },
        })
      ).toBe(true)
    })
  })

  describe('getParticipantMessageInfo', () => {
    const now = new Date('2024-01-10T12:00:00.000Z')
    const event = {
      entryEndDate: '2024-01-05' as const,
      eventType: 'NOME-B',
      invitationAttachment: 'common-attachment',
      invitationAttachments: { ALO: 'alo-attachment' },
      startDate: '2024-01-20' as const,
    }
    const aloSent = {
      class: 'ALO' as const,
      eventType: 'NOME-B',
      id: 'alo',
      invitationAttachmentSent: 'alo-attachment',
      messagesSent: { invitation: true },
    }
    const avoUnsent = {
      class: 'AVO' as const,
      eventType: 'NOME-B',
      id: 'avo',
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it('returns picked template with all selected registrations for confirmed state', () => {
      vi.useFakeTimers().setSystemTime(now)

      const result = getParticipantMessageInfo(event, 'confirmed', [aloSent, avoUnsent])

      expect(result).toEqual({
        canSend: true,
        recipients: [aloSent, avoUnsent],
        templateId: 'picked',
      })
    })

    it('returns only unsent invitation recipients for partially sent invited classes', () => {
      vi.useFakeTimers().setSystemTime(now)

      const result = getParticipantMessageInfo(event, 'invited', [aloSent, avoUnsent])

      expect(result).toEqual({
        canSend: true,
        recipients: [avoUnsent],
        templateId: 'invitation',
      })
    })

    it('disables invitation sending when all selected registrations already received the current invitation', () => {
      vi.useFakeTimers().setSystemTime(now)

      const result = getParticipantMessageInfo(event, 'invited', [aloSent])

      expect(result).toEqual({
        canSend: false,
        recipients: [],
        templateId: 'invitation',
      })
    })

    it('disables picked messages before the registration period is over', () => {
      vi.useFakeTimers().setSystemTime(new Date('2024-01-04T12:00:00.000Z'))

      const result = getParticipantMessageInfo(event, 'confirmed', [aloSent, avoUnsent])

      expect(result).toEqual({
        canSend: false,
        recipients: [aloSent, avoUnsent],
        templateId: 'picked',
      })
    })

    it('disables invitation messages before the registration period is over', () => {
      vi.useFakeTimers().setSystemTime(new Date('2024-01-04T12:00:00.000Z'))

      const result = getParticipantMessageInfo(event, 'invited', [aloSent, avoUnsent])

      expect(result).toEqual({
        canSend: false,
        recipients: [avoUnsent],
        templateId: 'invitation',
      })
    })
  })

  describe('getNextClass', () => {
    it.each<[RegistrationClass | undefined, RegistrationClass | undefined]>([
      ['AVO', 'ALO'],
      ['VOI', 'AVO'],
      [undefined, 'VOI'],
      [undefined, undefined],
    ])('should return %p for %p', (expected, current) => {
      expect(getNextClass(current)).toEqual(expected)
    })
  })

  describe('payment request template data (KOE-722)', () => {
    it('spells the fee, the paid part and the missing part out as money', () => {
      const t = ((key: string) => key) as unknown as Parameters<typeof getRegistrationEmailTemplateData>[5]
      const result = getRegistrationEmailTemplateData(
        registrationWithStaticDates,
        eventWithStaticDates,
        'https://example.com',
        '',
        '',
        t,
        { paymentBalance: { cost: 40, due: 5, excess: 0, paid: 35 } }
      )

      expect(result.paymentCost).toBe('40,00\u00A0€')
      expect(result.paymentPaid).toBe('35,00\u00A0€')
      expect(result.paymentDue).toBe('5,00\u00A0€')
    })
  })
})

describe('invitation payment gate', () => {
  // The ALO class has been invited; the trial itself is only picked, as it is when one class is ahead.
  const event = {
    classes: [{ class: 'ALO' as const, state: 'invited' as const }],
    cost: 40,
    costMember: 40,
    entryStartDate: '2026-01-01' as const,
    eventType: 'NOME-B',
    state: 'picked' as const,
  }
  const participant = {
    class: 'ALO' as const,
    createdAt: new Date('2026-01-02'),
    dog: { breedCode: '110' as const },
    eventType: 'NOME-B',
    group: { key: 'ALO-AP', number: 3 },
    messagesSent: { picked: true },
    owner: { membership: false },
    ownerHandles: true,
  }
  const paid = { ...participant, paidAmount: 40, paymentStatus: 'SUCCESS' as const }
  type Row = Parameters<typeof getPaymentPicture>[1] & Parameters<typeof isInvitationAwaitingPayment>[1]
  type GateEvent = Parameters<typeof getPaymentPicture>[0] & Parameters<typeof isInvitationAwaitingPayment>[0]
  const awaits = (e: GateEvent, r: Row) => isInvitationAwaitingPayment(e, r, getPaymentPicture(e, r, []))
  const sends = (e: GateEvent, r: Row) => shouldSendInvitationAfterPayment(e, r, getPaymentPicture(e, r, []))

  it('waits for an unpaid place lifted into an invited class', () => {
    expect(awaits(event, participant)).toBe(true)
    expect(sends(event, participant)).toBe(false)
  })

  it('waits for a reserve whose fee was refunded and that is then lifted into a place (KOE-1526)', () => {
    const refunded = { ...paid, refundAmount: 40, refundHandlingCost: 0 }
    expect(awaits(event, refunded)).toBe(true)
    expect(sends(event, refunded)).toBe(false)
  })

  it('sends once that place is paid for', () => {
    expect(awaits(event, paid)).toBe(false)
    expect(sends(event, paid)).toBe(true)
  })

  it('leaves a dog on the reserve list out of both', () => {
    const reserve = { ...participant, group: { key: 'reserve', number: 1 } }

    expect(awaits(event, reserve)).toBe(false)
    expect(sends(event, { ...reserve, ...paid, group: reserve.group })).toBe(false)
  })

  it('leaves a cancelled entry out of both', () => {
    const cancelled = { ...paid, cancelled: true }

    expect(awaits(event, { ...participant, cancelled: true })).toBe(false)
    expect(sends(event, cancelled)).toBe(false)
  })

  it('waits for the class to be invited', () => {
    const pickedEvent = { ...event, classes: [{ class: 'ALO' as const, state: 'picked' as const }] }

    expect(awaits(pickedEvent, participant)).toBe(false)
    expect(sends(pickedEvent, paid)).toBe(false)
  })

  it('does not repeat an invitation that has been sent', () => {
    const invited = { ...paid, messagesSent: { invitation: true, picked: true } }

    expect(awaits(event, { ...participant, messagesSent: invited.messagesSent })).toBe(false)
    expect(sends(event, invited)).toBe(false)
  })
})

describe('resolveInvitationRead', () => {
  const event = { eventType: 'NOME-B', invitationAttachment: 'attachment-2' }

  const sent = { eventType: 'NOME-B', invitationAttachmentSent: 'attachment-2', messagesSent: { invitation: true } }

  it('counts the first reading of the sent invitation', () => {
    expect(resolveInvitationRead(event, { ...sent, invitationRead: false }, true)).toEqual({
      attachment: 'attachment-2',
      read: true,
    })
  })

  it('counts a reading of an attachment newer than the one read before', () => {
    expect(
      resolveInvitationRead(event, { ...sent, invitationAttachmentRead: 'attachment-1', invitationRead: true }, true)
    ).toEqual({
      attachment: 'attachment-2',
      read: true,
    })
  })

  it('takes a legacy reading without a receipt as a reading of what was then sent', () => {
    expect(resolveInvitationRead(event, { ...sent, invitationRead: true }, true)).toEqual({ read: false })
  })

  it('does not count a reading the request does not make, or one of a cancelled registration', () => {
    expect(resolveInvitationRead(event, { ...sent, invitationRead: false }, undefined)).toEqual({ read: false })
    expect(resolveInvitationRead(event, { ...sent, cancelled: true, invitationRead: false }, true)).toEqual({
      read: false,
    })
  })

  it("counts a reading when nothing was sent, as a reading of the event's current attachment", () => {
    expect(resolveInvitationRead(event, { eventType: 'NOME-B', invitationRead: false }, true)).toEqual({
      attachment: 'attachment-2',
      read: true,
    })
  })
})

describe('isCompleteRegistration', () => {
  const stamped = {
    ...JSON.parse(JSON.stringify(registrationWithStaticDates)),
    createdAt: '2024-01-01T00:00:00.000Z',
    createdBy: 'anonymous',
    modifiedAt: '2024-01-01T00:00:00.000Z',
    modifiedBy: 'anonymous',
  }

  it('accepts a body the server has stamped', () => {
    expect(isCompleteRegistration(stamped)).toBe(true)
  })

  it.each([
    'agreeToTerms',
    'breeder',
    'dates',
    'dog',
    'eventType',
    'language',
    'notes',
    'qualifyingResults',
    'reserve',
  ])('rejects a body without %s', (field) => {
    expect(isCompleteRegistration({ ...stamped, [field]: undefined })).toBe(false)
  })
})

describe('removedKeptRegistrationField (KOE-1721)', () => {
  const handler = { email: 'handler@example.com', location: '', membership: false, name: 'Handler', phone: '' }
  const stored = { class: 'ALO' as const, handler, notes: '' }

  it('names a kept field the edit takes away, or sets to null', () => {
    expect(removedKeptRegistrationField(stored, { ...stored, handler: undefined })).toBe('handler')
    expect(removedKeptRegistrationField(stored, { ...stored, class: null })).toBe('class')
  })

  it('names none for a change, an emptied text, a field the stored entry lacks, or one outside the list', () => {
    expect(removedKeptRegistrationField(stored, { ...stored, class: 'AVO', notes: '' })).toBeUndefined()
    expect(
      removedKeptRegistrationField({ ...stored, class: null }, { handler: stored.handler, notes: '' })
    ).toBeUndefined()
    expect(removedKeptRegistrationField({ ...stored, teamEntry: { name: 'Kultaiset' } }, stored)).toBeUndefined()
  })

  it.each(['agreeToTerms', 'breeder', 'dates', 'dog', 'language', 'notes', 'reserve'] as const)(
    'keeps the %s every registration has',
    (field) => {
      const complete = JSON.parse(JSON.stringify(registrationWithStaticDates))

      expect(removedKeptRegistrationField(complete, { ...complete, [field]: undefined })).toBe(field)
    }
  )

  it('leaves out what every registration has but a participant never writes', () => {
    const complete = JSON.parse(JSON.stringify(registrationWithStaticDates))

    expect(removedKeptRegistrationField(complete, { ...complete, eventType: undefined, id: undefined })).toBeUndefined()
  })
})

describe('getRegistrationActorName', () => {
  const owners = [
    { email: 'first@example.com', key: 'owner-1', membership: false, name: 'First Owner' },
    { email: 'second@example.com', key: 'owner-2', membership: false, name: 'Second Owner' },
  ]
  const payer = { email: 'payer@example.com', name: 'Separate Payer', phone: '' }
  const handler = { email: 'handler@example.com', name: 'The Handler', phone: '' }

  it.each([
    ['the owner the ownerPays selection names', { ownerPays: 'owner-2', owners, payer }, 'Second Owner'],
    ['the legacy owner when ownerPays is true', { owner: owners[0], ownerPays: true, payer }, 'First Owner'],
    ['the separate payer when an owner does not pay', { ownerPays: false, owners, payer }, 'Separate Payer'],
    [
      'the handling person when no one is named as paying',
      { handler, ownerHandles: false, ownerPays: false, owners },
      'The Handler',
    ],
    [
      'the first owner for an unset ownerPays (KOE-1598)',
      { handler, ownerHandles: false, owners, payer },
      'First Owner',
    ],
    [
      'the owner the ownerHandles selection names',
      { ownerHandles: 'owner-2', ownerPays: false, owners },
      'Second Owner',
    ],
    ['the first owner when nothing else names a person', { owners }, 'First Owner'],
    ['anonymous for a body that names no one', {}, 'anonymous'],
    ['anonymous for null people', { handler: null, owners: null, payer: null }, 'anonymous'],
    [
      'the next person past a blank name',
      { handler, ownerHandles: false, ownerPays: false, owners, payer: { ...payer, name: '  ' } },
      'The Handler',
    ],
  ])('names %s', (_case, registration, expected) => {
    expect(getRegistrationActorName(registration)).toBe(expected)
  })

  it('marks the actor as named from the registration', () => {
    expect(registrationActor({ ownerPays: false, owners, payer })).toEqual({
      name: 'Separate Payer',
      source: 'registration',
    })
  })
})

/**
 * KOE-1454: the participant list names the last message in the language it is read in. The real
 * locales are used on purpose, so a renamed key or a wrong subject fails here.
 */
describe('getLastEmailText', () => {
  const sentAt = new Date('2023-01-01T12:00:00Z')
  // getFixedT returns i18next's own TFunction with the namespace fixed; the helper takes the plain one.
  const fi = i18n.getFixedT('fi') as TFunction
  const en = i18n.getFixedT('en') as TFunction

  it.each<[Registration['lastEmail'], string, string]>([
    [
      { context: 'cancel', sentAt, template: 'registration' },
      'Ilmoittautumisesi on peruttu 1.1.2023 14:00',
      'Registration cancelled 1.1.2023 14:00',
    ],
    [
      { context: '', sentAt, template: 'registration' },
      'Ilmoittautumisen vahvistus 1.1.2023 14:00',
      'Registration confirmation 1.1.2023 14:00',
    ],
    [
      { context: '', groupNumber: 2, sentAt, template: 'reserve' },
      'Varasijailmoitus (#2) 1.1.2023 14:00',
      'Reserve notification (#2) 1.1.2023 14:00',
    ],
    [
      { context: '', sentAt, template: 'reserve' },
      'Varasijailmoitus (#?) 1.1.2023 14:00',
      'Reserve notification (#?) 1.1.2023 14:00',
    ],
    [
      { context: 'cancel', sentAt, template: 'cancel-picked' },
      'Peruutusilmoitus koepaikalta 1.1.2023 14:00',
      'Cancel notice (picked) 1.1.2023 14:00',
    ],
    [{ context: '', sentAt, template: 'invitation' }, 'Koekutsu 1.1.2023 14:00', 'Invitation 1.1.2023 14:00'],
  ])("names %o in the reader's language", (lastEmail, expectedFi, expectedEn) => {
    expect(getLastEmailText(lastEmail, fi)).toBe(expectedFi)
    expect(getLastEmailText(lastEmail, en)).toBe(expectedEn)
  })

  it('reads a send time in its stored form, an ISO string', () => {
    expect(getLastEmailText({ context: '', sentAt: '2023-01-01T12:00:00.000Z', template: 'invitation' }, en)).toBe(
      'Invitation 1.1.2023 14:00'
    )
  })

  it('shows a message recorded as text before KOE-1454 as it was written', () => {
    expect(getLastEmailText('Peruutus 1.1.2026 12:00', en)).toBe('Peruutus 1.1.2026 12:00')
  })

  it('is empty when no message has been sent', () => {
    expect(getLastEmailText(undefined, en)).toBe('')
  })
})

describe('withoutRegistrationMoney', () => {
  const money = {
    openPayments: ['payment-1'],
    openRefunds: ['refund-1'],
    paidAmount: 50,
    paidAt: '2026-10-19T09:00:00.000Z',
    paymentCreationAt: '2026-10-19T08:59:00.000Z',
    paymentCreationStamp: 'stamp-1',
    paymentStatus: 'SUCCESS' as const,
    refundAmount: 10,
    refundAt: '2026-10-19T10:00:00.000Z',
    refundCreationAt: '2026-10-19T09:59:00.000Z',
    refundCreationStamp: 'stamp-2',
    refundHandlingCost: 2.5,
    refundStatus: 'SUCCESS' as const,
  }

  it('names every money field of a registration', () => {
    expect(REGISTRATION_MONEY_FIELDS.toSorted((a, b) => a.localeCompare(b))).toEqual(Object.keys(money))
  })

  it('leaves out the money and keeps the rest, without changing the registration it was given', () => {
    const registration = { eventId: 'event-1', id: 'registration-1', notes: 'notes', ...money }

    expect(withoutRegistrationMoney(registration)).toEqual({ eventId: 'event-1', id: 'registration-1', notes: 'notes' })
    expect(registration).toMatchObject(money)
  })

  it('answers a registration without money as it is', () => {
    const registration: Partial<JsonRegistration> = { id: 'registration-1' }

    expect(withoutRegistrationMoney(registration)).toEqual({ id: 'registration-1' })
  })
})

describe('isAdminRegistrationOperationField', () => {
  it.each(ADMIN_PROTECTED_REGISTRATION_FIELDS)('refuses %s', (field) => {
    expect(isAdminRegistrationOperationField(field)).toBe(false)
  })

  it.each(['notes', 'class', 'dog'])('accepts %s', (field) => {
    expect(isAdminRegistrationOperationField(field)).toBe(true)
  })

  it.each([0, undefined])('leaves a path segment that is no field name (%s) to the patch itself', (field) => {
    expect(isAdminRegistrationOperationField(field)).toBe(true)
  })
})

describe('withoutAdminProtectedFields', () => {
  it('leaves out every protected field and keeps the edit, without changing the registration it was given', () => {
    // A value on every protected field, so a field the copier missed would still be there.
    const protectedValues = Object.fromEntries(
      ADMIN_PROTECTED_REGISTRATION_FIELDS.map((field) => [field, `stored ${field}`])
    )
    const registration: Record<string, unknown> = {
      dog: registrationWithStaticDates.dog,
      notes: 'notes',
      ...protectedValues,
    }

    const result = withoutAdminProtectedFields(registration)

    expect(result).toEqual({ dog: registrationWithStaticDates.dog, notes: 'notes' })
    expect(registration).toEqual({ dog: registrationWithStaticDates.dog, notes: 'notes', ...protectedValues })
  })
})
