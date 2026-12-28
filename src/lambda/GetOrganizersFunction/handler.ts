import type { Organizer } from '../../types'
import type { KLIntYhdistys } from '../types/KLIntegraatio'
import { nanoid } from 'nanoid'
import { mapWithConcurrency } from '../../lib/utils'
import { authorizeAdmin } from '../lib/auth'
import { getKLIntegraatio } from '../lib/KLIntegraatio'
import { lambda, response } from '../lib/lambda'
import { logger } from '../lib/log'
import { addOrganizers, readOrganizers, renameOrganizer } from '../lib/repositories/organizerRepository'
import { publishAdminDataInvalidation } from '../lib/ws/actions'

/** Renames are independent single-row updates; a few at a time keep the refresh short. */
const RENAME_CONCURRENCY = 5

interface Rename {
  organizer: Organizer
  name: string
}

/** Which organizers the Kennel Club reports that the table lacks, and which it reports under a new name. */
const compareWithKennelClub = (existing: Organizer[], reported: KLIntYhdistys[]) => {
  const insert: Organizer[] = []
  const renames: Rename[] = []
  const byKcId = new Map(existing.map((organizer) => [organizer.kcId, organizer]))
  for (const { jäsennumero: kcId, yhdistys } of reported) {
    const name = yhdistys?.trim()
    // An association without a number or a name is no option to anyone, and no new name for a stored one.
    if (!kcId || !name) continue
    const old = byKcId.get(kcId)
    if (!old) {
      insert.push({ id: nanoid(10), kcId, name })
    } else if (old.name !== name) {
      renames.push({ name, organizer: old })
    }
  }
  return { insert, renames }
}

const refreshOrganizersLambda = lambda('refreshOrganizers', async (event) => {
  await authorizeAdmin(event)

  const { error, json, status } = await getKLIntegraatio().lueYhdistykset()
  if (status === 200 && Array.isArray(json)) {
    const { insert, renames } = compareWithKennelClub(await readOrganizers(), json)
    await mapWithConcurrency(renames, RENAME_CONCURRENCY, async ({ organizer, name }) => {
      logger.info('organizer name changed', { kcId: organizer.kcId, name, previous: organizer.name })
      await renameOrganizer(organizer.id, name)
    })
    if (insert.length) {
      await addOrganizers(insert)
    }
  } else {
    logger.error('lueYhdistykset failed, no organizer changed', { error, status })
  }
  await publishAdminDataInvalidation(['organizers'])
  const items = await readOrganizers()

  return response(200, items, event)
})

const getOrganizersLambda = lambda('getOrganizers', async (event) => {
  if (event.queryStringParameters && 'refresh' in event.queryStringParameters) {
    return refreshOrganizersLambda(event)
  }

  const items = await readOrganizers()

  return response(200, items, event)
})

export default getOrganizersLambda
