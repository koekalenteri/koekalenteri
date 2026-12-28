import { fetchJudgesForEventTypes, updateJudges } from '../lib/judge'
import { getKLIntegraatio } from '../lib/KLIntegraatio'
import { createOfficialDirectoryLambda } from '../lib/officialDirectory'
import { readJudgesIncludingDeleted } from '../lib/repositories/judgeRepository'
import { publishAdminDataInvalidation } from '../lib/ws/actions'

export default createOfficialDirectoryLambda({
  collection: 'judges',
  fetch: fetchJudgesForEventTypes,
  klint: getKLIntegraatio,
  onRefreshed: publishAdminDataInvalidation,
  readAll: readJudgesIncludingDeleted,
  role: 'judge',
  service: 'getJudges',
  update: updateJudges,
})
