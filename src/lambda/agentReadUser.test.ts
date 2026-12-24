import { readFileSync } from 'node:fs'
import { buildTemplate } from './test-utils/builtTemplate'
import { isRecord, listField, parseTemplate, recordField, templateEvaluator } from './test-utils/cloudFormation'

/**
 * The agents' read-only user in aws/agent-read-user.yaml, which is deployed by hand, against the
 * tables of the built template, which CI deploys.
 */
const { evaluate, resources } = templateEvaluator(
  parseTemplate(readFileSync('aws/agent-read-user.yaml', 'utf8')),
  'koekalenteri-agent-read',
  {}
)
const policy = evaluate(recordField(recordField(resources, 'AgentReadPolicy'), 'Properties').PolicyDocument)
const statements = listField(isRecord(policy) ? policy : {}, 'Statement').filter(isRecord)
const statement = (sid: string) => statements.find((candidate) => candidate.Sid === sid) ?? {}

/** Every table of the template by whether the agents read it in dev; a new table is decided here. */
const READABLE_IN_DEV = [
  'audit-table',
  'data-version-table',
  'dog-table',
  'email-templates-table',
  'event-registration-table',
  'event-stats-table-v3',
  'event-table-v3',
  'event-type-table-v2',
  'location-table',
  'organizer-table-v3',
  'transaction-table',
]
const REFUSED = [
  'email-suppression-table',
  'judge-table-v2',
  'official-table',
  'user-link-table-v2',
  'user-table-v2',
  'ws-connections-table',
]

const tableNames = () => {
  const stack = templateEvaluator(parseTemplate(buildTemplate()), 'koekalenteri-dev', {})

  return Object.values(stack.resources)
    .filter(isRecord)
    .filter((resource) => resource.Type === 'AWS::DynamoDB::Table')
    .map((resource) => String(stack.evaluate(recordField(resource, 'Properties').TableName)))
}

describe('the agents’ read-only user', () => {
  it('has every table of the template decided', () => {
    const decided = [...READABLE_IN_DEV, ...REFUSED].map((table) => `${table}-koekalenteri-dev`)

    expect(tableNames().toSorted()).toEqual(decided.toSorted())
  })

  it('reads the rows of the chosen dev tables only, and is refused all others', () => {
    const readable = READABLE_IN_DEV.map(
      (table) => `arn:aws:dynamodb:eu-north-1:123456789012:table/${table}-koekalenteri-dev*`
    )
    const denied = statement('NeverOtherData')

    expect(listField(statement('DevTrialData'), 'Resource')).toEqual(readable)
    expect(denied.Effect).toBe('Deny')
    expect(listField(denied, 'NotResource')).toEqual(readable)
    expect(listField(denied, 'Action')).toEqual(
      expect.arrayContaining([...listField(statement('DevTrialData'), 'Action'), 'dynamodb:PartiQLSelect'])
    )
  })

  it('reads the function logs of dev only, and is refused all others', () => {
    const logs = ['arn:aws:logs:eu-north-1:123456789012:log-group:/aws/lambda/koekalenteri-dev-*']
    const denied = statement('NeverOtherLogs')

    expect(listField(statement('DevFunctionLogs'), 'Resource')).toEqual(logs)
    expect(denied.Effect).toBe('Deny')
    expect(listField(denied, 'NotResource')).toEqual(logs)
  })

  it('is allowed nothing but reading', () => {
    const allowed = statements.filter(({ Effect }) => Effect === 'Allow').flatMap((item) => listField(item, 'Action'))

    expect(allowed.length).toBeGreaterThan(0)
    expect(
      allowed.filter(
        (action) => !/:(BatchGet|Describe|Filter|Get|List|Query$|Scan$|StartQuery$|StopQuery$)/i.test(String(action))
      )
    ).toEqual([])
  })
})
