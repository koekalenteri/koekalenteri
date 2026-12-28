import type { JsonObject } from '../../types'

/**
 * Types for Kennelliitto's Integraatio API (KLIntegraatio.ts).
 *
 * Response types follow real Testi2 responses, not the API document's tables: v1.01 of the API was read
 * on 15.10.2026 and v1.02 on 25.12.2026. Where no real sample exists the type says so. Of the write calls'
 * request bodies, Tallenna and Poista were taken by Testi2 on 25.12.2026; the others follow the API
 * document and are exercised with mocked fetch only.
 */

export enum KLKieli {
  Suomi = 1,
  Ruotsi,
  Englanti,
}

export const KLKieliToLang: Record<number, 'fi' | 'sv' | 'en'> = {
  1: 'fi',
  2: 'sv',
  3: 'en',
}

export type KLIntegraatioConfig = {
  KL_API_PWD: string
  KL_API_UID: string
  /** Base address of the API, per stack, e.g. https://rajapinta.kennelliitto.fi/KennelliittoAPI_JulkinenTesti2/ */
  KL_INT_API_URL: string
  /** Token endpoint, per stack. */
  KL_INT_SSO_URL: string
}

/** The fields of the token response the client reads. */
export type KLIntegraatioToken = {
  access_token: string
  /** Seconds. Testi2 answered both 1799 and 3600, so it is never hardcoded. */
  expires_in: number
  token_type: string
}

export type KLIntegraatioResult<T> = {
  /** Set when the call failed without a usable body (network error, unreadable body). */
  error?: string
  json?: T
  status: number
  /**
   * The reasons KL gave for a 400, 403 or 404, also logged; for a refusal without them, its `title` (the 403
   * `{ "title": "Ei käyttöoikeutta." }` of an endpoint the credentials have no right to) as the one reason.
   */
  virheet?: string[]
}

type KLIntKoemuodonTulos = {
  hylätty: boolean
  järjestys: number
  /**
   * The rows Kennelliitto flags as a stop (`NKM-`, `A-`, `ALO-`/`AVO-`/`VOI-`, the `Kesk.` info row; per
   * format in KLIntegraatio-fixtures). The flag does not constrain what Tallenna takes: see
   * `STOPPED_RESULT_CODE` in src/lib/results.ts.
   */
  keskeytys: boolean
  /**
   * The point range Kennelliitto lists for the result. Omakoira does not enforce it as listed, and its
   * checks changed within a day (Testi2, 2.11.2026, with AVO0/VOI0 and ALO- listed as 0 to 49, ALO0,
   * AVO- and VOI- as 0 to 0): in the afternoon it refused 60 on AVO0, VOI0 and ALO- and took 30 and 60 on
   * ALO0, AVO- and VOI-; in the evening it took 60 on AVO0 and 63.75 on VOI0, and still refused 60 on ALO-
   * and 80 on ALO2. Nothing reads it; a refusal of the points is retried with 0 instead (KOE-1676).
   */
  pisteetMax: number
  pisteetMin: number
  /** The result string as KL spells it, e.g. ALO1, VOI-, sert, vara sert. */
  tulos: string
  tulostyypinNimi: string
  tulostyyppi: number
}

type KLIntKoemuodonTapahtuma = {
  /** The number of the event, since v1.02. */
  tapahtuma?: number
  tapahtumanNimi: string
  tapahtumantyyppi: number
  tapahtumantyyppiNimi: string
}

export type KLIntKoemuoto = {
  koemuoto: string
  luokat: string[]
  nimi: string
  /**
   * Always empty in the real NOWT, NOME-A, NOME-B, NOU and NKM responses, so the element type is
   * not known.
   */
  osaAlueet: JsonObject[]
  /** Always empty in the real responses, like osaAlueet. */
  osaAlueValinnat: JsonObject[]
  tapahtumat: KLIntKoemuodonTapahtuma[]
  tarkenteet: string[]
  tulokset: KLIntKoemuodonTulos[]
}

export type KLIntKoemuotoParametrit = {
  koemuoto: string
}

/**
 * A chief judge or a trial official of Koe/Ylituomarit or Koe/Koetoimitsijat (Testi2 and production,
 * 28.12.2026, KOE-1754). The document of v1.02 names only the first three fields. The contact fields are
 * optional here for that reason: one that is not in the row is not known, which is not the same as the
 * empty string of a person who has none.
 */
export type KLIntKoeHenkilö = {
  jäsennumero: number
  nimi: string
  /** The number of the district; its name is in Yleista/Kennelpiirit. */
  kennelpiiri: number
  paikkakunta?: string | null
  puhelin?: string | null
  sähköposti?: string | null
}

/** One district of Yleista/Kennelpiirit (Testi2, 28.12.2026). */
export type KLIntKennelpiiri = {
  kennelpiiri: string
  numero: number
}

/**
 * One town of Yleista/Paikkakunnat (Testi2, 28.12.2026: 308). The API document (v1.02) spells the
 * numbers `kennelpiiriNumero` and `paikkakuntaNumero`.
 */
export type KLIntPaikkakunta = {
  kennelpiiri: string
  kennelpiirinumero: number
  kuntanumero: number
  paikkakunta_FI: string
  paikkakunta_SV: string
}

/**
 * One association of Yleista/Yhdistykset (Testi2, 28.12.2026: 1294). The list has every association, not
 * only the ones that hold trials.
 */
export type KLIntYhdistys = {
  jäsennumero: number
  /** The district's number, 0 for a breed association. */
  kennelpiiri: number
  yhdistys: string
}

/** One format of Koe/Koemuodot (Testi2, 28.12.2026). Four of the 63 have an empty name in Swedish and English. */
export type KLIntKoemuotoListassa = {
  /** The abbreviation, such as NOME-B. */
  koemuoto: string
  nimi: string
}

export type KLIntKieliParametrit = {
  Kieli: number
}

/** What both versions of the API call by the same name in a trial of the Koe/Kokeet list. */
type KLIntKoeListassaYhteiset = {
  alku: string
  /** null for trials that KL has not given a GUID, which is most of the old ones. */
  koeGUID: string | null
  koeTunnus: string
  /** The abbreviation (NOME-B) in v1.02, the name in words in v1.01. */
  koemuoto: string
  kokokaudenkoe: boolean
  kennelpiiri: number
  loppu: string
  paikkakunta: string
  tarkenne: string
  tila: number
  yhdistysNimi: string
  yhdistysNumero: number
  ylituomariNimi: string
  ylituomariNumero: number
}

/** One trial in the Koe/Kokeet list, under the names of v1.02 whichever version answered. */
export type KLIntKoeListassa = KLIntKoeListassaYhteiset & {
  /** The name of the event, such as SM-NOME-B; empty for a trial that is none. */
  tapahtumanNimi: string
  tapahtumantyyppiNimi: string
  tilaNimi: string
}

/**
 * A trial of the Koe/Kokeet list as KL sends it, which KLIntegraatio.lueKokeet turns into
 * {@link KLIntKoeListassa}. v1.02 (Testi2, 25.12.2026) sends `tapahtumanNimi`, `tapahtumantyyppiNimi`,
 * `tilaNimi` and `tapahtuma` as a number, which the document leaves out: 0 for none, 1 for SM-NOME-B.
 * v1.01 (Testi2, 15.10.2026) sent the same three as `tapahtuma`, a string, `tyyppi` and `tilanNimi`.
 * Which one production answers has not been measured; the v1.01 names can go when it answers v1.02.
 */
export type KLIntKoeListassaWire = KLIntKoeListassaYhteiset & {
  tapahtuma?: number | string
  tapahtumanNimi?: string
  tapahtumantyyppiNimi?: string
  tilaNimi?: string
  tilanNimi?: string
  tyyppi?: string
}

export type KLIntKokeetParametrit = {
  /** yyyy-MM-dd */
  alku: string
  /** yyyy-MM-dd */
  loppu: string
  koemuoto: string
  /** The organizer's number. Testi2 lists only that organizer's trials (checked 15.10.2026). */
  yhdistys?: number
}

type KLIntRajoitus = {
  lisätieto: string
  rajoitus: number
  rajoitusNimi: string
}

export type KLIntHenkilö = {
  jäsennumero: number | null
  nimi: string
  puhelin: string
  sähköposti: string
  tehtävä: string
}

/**
 * The Koe/Lue answer. v1.01 spelled the two `tapahtumantyyppi` fields `tapahtumatyyppi` and
 * `tapahtumatyyppiNimi`; nothing reads them.
 */
export type KLIntKoe = {
  alku: string
  henkilöstö: KLIntHenkilö[]
  ilmoittautuminen_Alku: string
  ilmoittautuminen_Linkki: string
  ilmoittautuminen_Lisätiedot: string
  ilmoittautuminen_Loppu: string
  julkisetLisätiedot: string
  kennelpiiri: number
  koeGUID: string | null
  koeTunnus: string
  koemuoto: string
  /** The real samples had empty lists, so the element types are assumed to be strings like in Koemuoto. */
  luokat: string[]
  loppu: string
  osallistumismaksu: number
  paikka: string
  paikkakunta: string
  rajoitukset: KLIntRajoitus[]
  tapahtumantyyppi: number
  tapahtumantyyppiNimi: string
  tarkenteet: string[]
  tila: number
  tilaNimi: string
  tilinumero: string
  verkkosivut: string
  viitenumero: string
  yhdistys: number
  yhdistysNimi: string
  ylituomari: number
  ylituomariNimi: string
}

/** Koe/Lue takes one of the two. */
export type KLIntKoeLueParametrit =
  { koeGuid: string; koeTunnus?: undefined } | { koeGuid?: undefined; koeTunnus: string }

/** Koira takes exactly one of the four (KL answers 400 otherwise). */
export type KLIntKoiraParametrit =
  { rekisterinumero: string } | { tunnistusmerkinta: string } | { nimi: string } | { id: number }

/**
 * The Koira answer, from real Testi2 responses. A dog KL does not find, and a dead one, is a 404
 * `Ei tulosta` in v1.02 (25.12.2026). In v1.01 (15.10.2026) it came back as 200 with every string empty
 * and every other field null, so check `rekisterinumero` before trusting it (KLIntegraatio.lueKoira
 * does). An unknown birth date can be `0001-01-01T00:00:00`.
 */
export type KLIntKoira = {
  /** In every v1.02 answer; the v1.01 samples (koira-*.json) have none. */
  id?: number
  id_Emä: number | null
  id_Isä: number | null
  id_Sukupuoli: number | null
  nimi: string
  rekisterinumero: string
  rotu: string
  rotukoodi: string
  sukupuoli: string
  /** yyyy-MM-ddT00:00:00 */
  syntymäaika: string | null
  tittelit: string
  tunnistusmerkintä: string
  väri: string
}

/** One result of Koira/Koetulokset (Testi2, 28.12.2026: 386 results of 18 dogs, every field in each). */
export type KLIntKoetulos = {
  /** yyyy-MM-ddT00:00:00 */
  aika: string
  /** The abbreviation, such as NOME-B. */
  koemuoto: string
  lisämerkinnät: string
  luokka: string
  paikkakunta: string
  pisteet: number
  sijoitus: number
  /** Such as "yleinen" or "piirimestaruuskoe". The old API and v1.01 called it `tapahtumanTyyppi`. */
  tapahtumantyyppiNimi: string
  tarkenne: string
  tulos: string
  tuomari: string
}

/**
 * Request body of Koe/Tulos/Tallenna, from the API document. Testi2 took it on 2.11.2026 (AVO3 with
 * pisteet 63.75: 200), so decimals are accepted.
 *
 * `lisätiedot` is a list also when there is one: Testi2 took `["SERT"]` and `["SERT", "MESTARI"]` and
 * refused a string with 400 (25.12.2026, KOE-1754).
 */
export type KLIntTulosTallenna = {
  hylätty: boolean
  keskeytetty: boolean
  koeGUID: string
  lisätiedot?: string[]
  nimi: string
  palkintotuomarit: number[]
  pisteet?: number
  päivä: string
  rekisterinumero: string
  sijoitus?: number
  tarkenne?: string
  tulos: string
  tuomarit: number[]
}

/**
 * The answer of Koe/Tulos/Tallenna. Testi2 answers a bare number, the id of the saved result (200, body
 * `4434312`, 2.11.2026); the API document's `{ TulosId }` is kept in case production follows it.
 */
export type KLIntTulosTallennaVastaus = number | { TulosId: number }

/**
 * Request body of Koe/Tulos/Poista, verified on Testi2 25.12.2026 (200, body `1`; 400 when the result is
 * already gone). A dog has one result in a trial, so no day is given.
 */
export type KLIntTulosPoista = {
  koeGUID: string
  rekisterinumero: string
}

/** One country of Yleista/Maat (Testi2, 27.10.2026). Many `maaKoodi` values end in a space ("SE "). */
export type KLIntMaa = {
  maa: string
  maaKoodi: string
  /** The registries whose prefix a dog's registration number of the country starts with. */
  rekisterit: string[]
}

/**
 * Request body of Koira/Ulkomainen, from the API document (no real sample: the endpoint answered 403 for
 * our credentials on 27.10.2026). Every field is required. Sent in camelCase like Koe/Tulos/Tallenna.
 */
export type KLIntUlkomainenKoira = {
  /** Country code, never FI. */
  maa: string
  nimi: string
  /** Must start with a registry of `maa`, and never with FI, ER or EJ. */
  rekisterinumero: string
  rotukoodi: string
  /** id_Sukupuoli: 101 male, 102 female. */
  sukupuoli: number
  /** yyyy-MM-dd */
  syntymäaika: string
  /** Exactly 15 digits. */
  tunnistusmerkintä: string
}

/** Kennelliitto took the write: any 2xx, since 201 and 204 are as good as 200 for a call whose answer says nothing more. */
export const isKlAccepted = (status: number): boolean => status >= 200 && status < 300

/** Koe/AsetaTila 1253 hands the trial to the chief judge for approval. */
export const KL_TILA_YLITUOMARIN_HYVÄKSYTTÄVÄKSI = 1253

/** Request body of Koe/AsetaTila, from the API document (no real sample). */
export type KLIntAsetaTila = {
  koeGUID: string
  tila: number
}
