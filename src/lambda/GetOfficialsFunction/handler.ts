import { getKLIntegraatio } from '../lib/KLIntegraatio'
import { fetchOfficialsForEventTypes, updateOfficials } from '../lib/official'
import { createOfficialDirectoryLambda } from '../lib/officialDirectory'
import { readOfficialsIncludingDeleted } from '../lib/repositories/officialRepository'
import { publishAdminDataInvalidation } from '../lib/ws/actions'

export default createOfficialDirectoryLambda({
  collection: 'officials',
  fetch: fetchOfficialsForEventTypes,
  klint: getKLIntegraatio,
  onRefreshed: publishAdminDataInvalidation,
  readAll: readOfficialsIncludingDeleted,
  role: 'officer',
  service: 'getOfficials',
  update: updateOfficials,
})
