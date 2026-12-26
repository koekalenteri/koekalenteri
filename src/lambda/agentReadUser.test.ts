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
  'settlement-table',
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

  it('lists the files of the dev access log bucket only', () => {
    const listing = statements.filter((item) =>
      listField(item, 'Action').some((action) => /^s3:ListBucket/i.test(String(action)))
    )

    expect(listing.map((item) => [item.Sid, listField(item, 'Action'), listField(item, 'Resource')])).toEqual([
      ['DevAccessLogNames', ['s3:ListBucket'], ['arn:aws:s3:::koekalenteri-dev-bucket-logs']],
    ])
  })

  // Written out, since a deny that loses an action, or gains a condition, refuses less without a word.
  it('is refused these actions whatever else is attached to it', () => {
    const denied = statements.filter(({ Effect }) => Effect === 'Deny')

    expect(denied.map((item) => [item.Sid, listField(item, 'Action')])).toEqual([
      [
        'NeverOtherLogs',
        ['logs:FilterLogEvents', 'logs:GetLogEvents', 'logs:StartLiveTail', 'logs:StartQuery', 'logs:Unmask'],
      ],
      [
        'NeverOtherData',
        [
          'dynamodb:BatchGetItem',
          'dynamodb:ExportTableToPointInTime',
          'dynamodb:GetItem',
          'dynamodb:GetRecords',
          'dynamodb:PartiQLSelect',
          'dynamodb:Query',
          'dynamodb:ReadDataForReplication',
          'dynamodb:Scan',
        ],
      ],
      [
        'Never',
        [
          'cloudformation:DescribeChangeSet',
          'cloudformation:DescribeEvents',
          'cloudformation:DescribeStackEvents',
          'cloudformation:DescribeStackResourceDrifts',
          'cognito-idp:AdminGet*',
          'cognito-idp:AdminList*',
          'cognito-idp:DescribeIdentityProvider',
          'cognito-idp:DescribeUserPoolClient',
          'cognito-idp:List*',
          'kms:Decrypt',
          'lambda:GetFunction',
          'lambda:GetFunctionConfiguration',
          'lambda:InvokeFunction',
          'lambda:ListFunctions',
          'lambda:ListVersionsByFunction',
          'logs:DescribeQueries',
          's3:GetObject',
          's3:GetObjectVersion',
          'secretsmanager:BatchGetSecretValue',
          'secretsmanager:GetSecretValue',
          'ssm:GetParameter',
          'ssm:GetParameterHistory',
          'ssm:GetParameters',
          'ssm:GetParametersByPath',
          'sts:AssumeRole',
        ],
      ],
    ])
    expect(denied.filter((item) => 'Condition' in item)).toEqual([])
    expect(listField(statement('Never'), 'Resource')).toEqual(['*'])
  })

  it('has this policy and the sign-in only, and no access key', () => {
    expect(recordField(resources, 'AgentUser').Properties).toEqual({
      ManagedPolicyArns: ['arn:aws:iam::aws:policy/SignInLocalDevelopmentAccess', { Ref: 'AgentReadPolicy' }],
      UserName: 'koekalenteri-agent',
    })
    expect(
      Object.values(resources)
        .filter(isRecord)
        .map((resource) => resource.Type)
    ).toEqual(['AWS::IAM::User', 'AWS::IAM::ManagedPolicy'])
  })

  it('is allowed nothing but reading', () => {
    const allowed = statements.filter(({ Effect }) => Effect === 'Allow').flatMap((item) => listField(item, 'Action'))
    const refused = listField(statement('Never'), 'Action')

    expect(allowed.length).toBeGreaterThan(0)
    expect(statements.filter((item) => 'NotAction' in item)).toEqual([])
    // A wildcard would open what the lists above look for by name.
    expect(allowed.filter((action) => String(action).includes('*'))).toEqual([])
    expect(allowed.filter((action) => refused.includes(action) || String(action).startsWith('sts:'))).toEqual([])
    expect(
      allowed.filter(
        (action) => !/:(BatchGet|Describe|Filter|Get|List|Query$|Scan$|StartQuery$|StopQuery$)/i.test(String(action))
      )
    ).toEqual([])
  })
})
