import type { Certificate, JsonEventResult, JsonRegistration, Registration } from '../types'
import type { FormatOwner } from './event'
import type { ResultCode } from './results'
import { classAwardsCertificates } from './event'
import {
  getRegistrationClass,
  getRegistrationGroupDay,
  getRegistrationPlacement,
  isScorableRegistration,
} from './registration'

export const CERTIFICATES: readonly Certificate[] = ['cert', 'resCert']

type CertificateFields = Pick<JsonEventResult, Certificate>

/** The certificate stored on a result. A dog has one or none: the write boundary refuses both. */
export const certificateOf = (result: CertificateFields | undefined): Certificate | undefined =>
  CERTIFICATES.find((certificate) => result?.[certificate])

/**
 * What a save sends to leave the dog with the certificate, or with none. Both fields are named, since one
 * left out keeps its stored value (KOE-1704). An unchanged certificate is not sent at all.
 */
export const certificateChange = (
  certificate: Certificate | undefined,
  stored: CertificateFields | undefined
): CertificateFields =>
  certificate === certificateOf(stored) ? {} : { cert: certificate === 'cert', resCert: certificate === 'resCert' }

/** What the secretary should check of a dog's certificate. The judge decides, so none of these stops a save. */
export type CertificateWarning = 'noFirstPrize' | 'otherPlacement' | 'sameCertificate' | 'tooFewDogs'

/** The dogs a certificate takes (§3.4, §5.4.1). */
const MIN_DOGS = 6

/** A dog of the trial with what is on screen for it: its certificate and, where it has one, its result. */
export interface CertificateRow {
  registration: Pick<
    Registration | JsonRegistration,
    'cancelled' | 'class' | 'eventType' | 'group' | 'id' | 'startGroup'
  >
  certificate?: Certificate
  resultCode?: ResultCode
  /** The rank the points give it (`placementsFor`), where it has one. */
  placement?: number
}

/**
 * The dogs that compete for the same certificate, by day where each day has its own. NOWT's VOI is ranked a
 * day at a time (`placementsFor`). NOME-A and the championships are one trial with one winner also over two
 * days (§8.2, §15). The class says nothing more: only one class of a trial awards certificates.
 */
const contestOf = ({ registration }: CertificateRow, event: FormatOwner): string =>
  event.eventType === 'NOWT' ? getRegistrationGroupDay(getRegistrationPlacement(registration)?.date) : ''

/**
 * Whether the dog stands where its certificate goes: SERT to the winner, vara-SERT to the second. Of dogs tied
 * for the win the judges name the second. Only a NOWT day has ranks to go by: NOME-A stores no placement, and
 * the ranks of a championship are by day while its certificates are not.
 */
const standsForCertificate = (
  { certificate, placement }: CertificateRow,
  dogs: readonly CertificateRow[],
  event: FormatOwner
): boolean => {
  if (event.eventType !== 'NOWT' || placement === undefined) return true
  if (placement === 1) return certificate === 'cert' || dogs.filter((dog) => dog.placement === 1).length > 1
  return placement === 2 && certificate === 'resCert'
}

/** The dogs that compete with each other for a certificate, contest by contest. A class that awards none has none. */
const contestsOf = (rows: readonly CertificateRow[], event: FormatOwner): Iterable<CertificateRow[]> => {
  const contests = new Map<string, CertificateRow[]>()
  const competing = rows.filter(
    ({ registration }) =>
      isScorableRegistration(registration) && classAwardsCertificates(event, getRegistrationClass(registration, event))
  )
  for (const row of competing) {
    const contest = contestOf(row, event)
    contests.set(contest, [...(contests.get(contest) ?? []), row])
  }
  return contests.values()
}

/** What to check of one dog's certificate among the dogs it competes with. */
const warningsOf = (dog: CertificateRow, dogs: readonly CertificateRow[], event: FormatOwner): CertificateWarning[] => {
  const { certificate, resultCode } = dog
  if (!certificate) return []
  const found: CertificateWarning[] = []
  if (resultCode !== '1') found.push('noFirstPrize')
  else if (!standsForCertificate(dog, dogs, event)) found.push('otherPlacement')
  if (dogs.length < MIN_DOGS) found.push('tooFewDogs')
  if (dogs.filter((other) => other.certificate === certificate).length > 1) found.push('sameCertificate')
  return found
}

/**
 * What to check of each dog's certificate, by registration id, against §3.4 (NOME-A) and §5.4.1 (NOWT):
 * the certificate goes to the winner and the reserve certificate to the second of the dogs with a first
 * prize, and at least six dogs have to have taken part. Every start counts as taking part, a dog without a
 * result yet included.
 */
export const certificateWarnings = (
  rows: readonly CertificateRow[],
  event: FormatOwner
): Map<string, CertificateWarning[]> => {
  const warnings = new Map<string, CertificateWarning[]>()
  for (const dogs of contestsOf(rows, event)) {
    for (const dog of dogs) {
      const found = warningsOf(dog, dogs, event)
      if (found.length) warnings.set(dog.registration.id, found)
    }
  }
  return warnings
}
