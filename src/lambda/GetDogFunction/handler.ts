import type { BreedCode, DogName, JsonDog, JsonEventType, JsonTestResult } from '../../types'
import type KLIntegraatio from '../lib/KLIntegraatio'
import type { KLIntKoetulos, KLIntKoira } from '../types/KLIntegraatio'
import { differenceInMinutes } from 'date-fns/differenceInMinutes'
import { klDay } from '../../lib/day'
import { dogGenderOfKc } from '../../lib/kennelliittoResults'
import { getKLIntegraatio, isNoResult } from '../lib/KLIntegraatio'
import { getParam, LambdaError, lambda, response } from '../lib/lambda'
import { logger } from '../lib/log'
import { readDog, writeDog } from '../lib/repositories/dogRepository'
import { readEventTypes } from '../lib/repositories/eventTypeRepository'
import { KLKieli } from '../types/KLIntegraatio'

export const filterDogResults = (
  dog: JsonDog,
  eventTypes: ReadonlyArray<Pick<JsonEventType, 'active' | 'eventType'>>
): JsonDog => {
  if (!dog.results) return dog

  const activeEventTypes = new Set(eventTypes.filter(({ active }) => active).map(({ eventType }) => eventType))
  return { ...dog, results: dog.results.filter(({ type }) => activeEventTypes.has(type)) }
}

const mapResult = (result: KLIntKoetulos): JsonTestResult => {
  const notes = (result.lisämerkinnät || '').toLocaleLowerCase().trim()
  const resCert = /vara[ -]sert/.test(notes)
  const cert = !resCert && /sert/.test(notes)
  const resCacit = /vara[ -]cacit/.test(notes)
  const cacit = !resCacit && /cacit/.test(notes)

  return {
    cacit,
    cert,
    class: result.luokka,
    // A result with no day is stored with an empty date, which every reader takes as none.
    date: klDay(result.aika) ?? '',
    ext: result.tarkenne,
    judge: result.tuomari,
    location: result.paikkakunta,
    notes: result.lisämerkinnät,
    points: result.pisteet,
    rank: result.sijoitus,
    resCacit,
    resCert,
    result: result.tulos,
    subType: result.tapahtumantyyppiNimi,
    type: result.koemuoto,
  }
}

/** @returns the dog's results, or undefined when they could not be read */
const readResults = async (klint: KLIntegraatio, regNo: string): Promise<JsonTestResult[] | undefined> => {
  const answer = await klint.lueKoiranKoetulokset({ Kieli: KLKieli.Suomi, rekisterinumero: regNo })
  if (answer.status === 200 && Array.isArray(answer.json)) return answer.json.map(mapResult)
  // The dog itself was just found, so this says it has no results.
  if (isNoResult(answer)) return []

  logger.error('lueKoiranKoetulokset failed', { error: answer.error, regNo, status: answer.status })
  return undefined
}

/** @returns the parent's name, or undefined when Kennelliitto gives none */
const readParent = async (klint: KLIntegraatio, id?: number | null): Promise<DogName | undefined> => {
  if (!id) return undefined
  const { json, status } = await klint.lueKoira({ id })
  if (status !== 200 || !json) return undefined
  return {
    name: [json.tittelit, json.nimi]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' '),
  }
}

/** The stored dog with what Kennelliitto answers of it. A field that is null or not in the answer stays as stored. */
const mergeDog = (json: KLIntKoira, stored?: JsonDog): JsonDog => ({
  ...stored,
  breedCode: (json.rotukoodi as BreedCode | undefined) ?? stored?.breedCode,
  // Kennelliitto's empty date is an answer: no birth date.
  dob: json.syntymäaika ? klDay(json.syntymäaika) : stored?.dob,
  gender: dogGenderOfKc(json.id_Sukupuoli) ?? stored?.gender,
  kcId: json.id ?? stored?.kcId,
  name: json.nimi ?? stored?.name,
  refreshDate: new Date().toISOString(),
  regNo: json.rekisterinumero,
  rfid: json.tunnistusmerkintä ?? stored?.rfid,
  titles: json.tittelit ?? stored?.titles,
})

/**
 * The dog as Kennelliitto has it now, stored. A dog it says it does not have, unknown or dead, is not found,
 * whatever is stored of it. When it fails to answer, the stored dog stands in, however old. Nothing stored
 * is deleted, and only an answer renews its date.
 */
const refreshDog = async (regNo: string, stored?: JsonDog): Promise<JsonDog> => {
  const klint = getKLIntegraatio()
  const answer = await klint.lueKoira({ rekisterinumero: regNo })
  if (isNoResult(answer)) throw new LambdaError(404, 'not found')

  const { error, json, status } = answer
  if (status !== 200 || !json) {
    logger.error('lueKoira failed', { error, regNo, status })
    if (stored) return stored
    // The form lets the details be typed for a dog that is not found, and only then.
    throw new LambdaError(404, `Upstream error: ${error ?? status}`)
  }

  const [dam, sire, results] = await Promise.all([
    readParent(klint, json.id_Emä),
    readParent(klint, json.id_Isä),
    // Of a dog with several numbers, the results are under the one the answer has.
    readResults(klint, json.rekisterinumero),
  ])
  const dog: JsonDog = {
    ...mergeDog(json, stored),
    // A parent's name stays when the parent is not found: it may only have died.
    dam: dam ?? stored?.dam,
    results: results ?? stored?.results ?? [],
    sire: sire ?? stored?.sire,
  }
  await writeDog(dog)
  return dog
}

const getDogLambda = lambda('getDog', async (event) => {
  const regNo = getParam(event, 'regNo').replaceAll('~', '/')

  const item = await readDog(regNo)

  const itemAge = item?.refreshDate ? differenceInMinutes(new Date(), new Date(item.refreshDate)) : 0
  // A row stored before the lookup stamped its time (43c705280, 2022) is as stale as can be: the form
  // reads a dog without one as entered by hand (`typedDogFields`, KOE-1650).
  const unstamped = Boolean(item) && !item?.refreshDate
  // `?refresh` needs no sign-in, so it is honoured at most once a minute per dog: within the minute
  // the row Kennelliitto just gave is the answer it would give again (KOE-1620).
  const refreshAsked = Boolean(event.queryStringParameters && 'refresh' in event.queryStringParameters)
  const refresh = (refreshAsked && itemAge >= 1) || itemAge > 60 || unstamped

  logger.debug('cached dog', { cached: Boolean(item), itemAge, refresh, regNo })

  const dog = !item || refresh ? await refreshDog(regNo, item) : item

  return response(200, filterDogResults(dog, await readEventTypes()), event)
})

export default getDogLambda
