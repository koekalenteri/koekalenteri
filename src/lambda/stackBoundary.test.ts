import type { PolicyStatement } from './test-utils/templateRoles'
import { readFileSync } from 'node:fs'
import { buildTemplate } from './test-utils/builtTemplate'
import { isRecord, listField, parseTemplate, recordField, templateEvaluator } from './test-utils/cloudFormation'
import { attachedStatements, policyStatements, templateRoles } from './test-utils/templateRoles'

/**
 * The permissions boundary of the stacks' roles (KOE-1612): StackBoundary in
 * aws/github-deploy-role.yaml, which is deployed by hand, against the roles of the built template,
 * which CI deploys, and against what the deploy role itself may do.
 */
const stackTemplate = buildTemplate()
const deployTemplate = parseTemplate(readFileSync('aws/github-deploy-role.yaml', 'utf8'))

const STAGES = ['dev', 'test', 'prod']
const IAM = 'arn:aws:iam::123456789012'
const BOUNDARY = `${IAM}:policy/koekalenteri-stack-boundary`

/** The deploy role's template as deployed with the parameters. */
const deployed = (parameters: Record<string, string> = {}) =>
  templateEvaluator(deployTemplate, 'koekalenteri-github-deploy', parameters)

const boundaryDocument = deployed().evaluate(
  recordField(recordField(deployed().resources, 'StackBoundary'), 'Properties').PolicyDocument
)

/**
 * Whether an IAM pattern covers a value. The value may be a pattern itself: its wildcards are compared
 * as plain characters, which only another wildcard covers.
 */
const covers = (pattern: string, value: string) =>
  new RegExp(`^${pattern.replaceAll(/[$()+.?[\\\]^{|}]/g, String.raw`\$&`).replaceAll('*', '.*')}$`).test(value)

// IAM reads action names without regard to case, resources as written.
const coversAction = (pattern: string, action: string) => covers(pattern.toLowerCase(), action.toLowerCase())

const statementCovers = (statement: PolicyStatement, action: string, resource: string) =>
  statement.actions.some((pattern) => coversAction(pattern, action)) &&
  statement.resources.some((pattern) => covers(pattern, resource))

const boundary = policyStatements(boundaryDocument, 'StackBoundary')

/** The action and resource pairs the statements grant outside the boundary. */
const outsideBoundary = (statements: PolicyStatement[]) =>
  statements.flatMap(({ actions, resources }) =>
    actions.flatMap((action) =>
      resources
        .filter((resource) => !boundary.some((statement) => statementCovers(statement, action, resource)))
        .map((resource) => `${action} on ${resource}`)
    )
  )

describe.each(STAGES)('the roles of koekalenteri-%s', (stage) => {
  const roles = [...templateRoles(stackTemplate, stage)]

  it('all have the boundary', () => {
    expect(roles.length).toBeGreaterThan(0)
    expect(roles.filter(([, role]) => role.boundary !== BOUNDARY).map(([name]) => name)).toEqual([])
  })

  // A grant outside the boundary deploys, and IAM then refuses its calls. Add it to StackBoundary, and
  // have aws/github-deploy-role.yaml deployed by hand before the change is merged (aws/README.md).
  it('are granted nothing outside the boundary', () => {
    const outside = roles.flatMap(([name, role]) =>
      outsideBoundary(role.statements).map((grant) => `${name}: ${grant}`)
    )

    expect(outside).toEqual([])
  })
})

interface Grant {
  action: string
  resource: string
}

const grantsOf = (statements: PolicyStatement[]): Grant[] =>
  statements.flatMap(({ actions, resources }) =>
    actions.flatMap((action) => resources.map((resource) => ({ action, resource })))
  )

/**
 * The actions and resource patterns of the statements that no grant needs. What is on every resource
 * must be granted on every resource.
 */
const unneededIn = (statements: PolicyStatement[], grants: Grant[]) => {
  const isNeeded = (action: string, pattern: string) =>
    grants.some(
      (grant) =>
        coversAction(action, grant.action) &&
        (pattern === '*' ? grant.resource === '*' : covers(pattern, grant.resource))
    )

  return statements.flatMap(({ actions, resources }) => [
    ...actions.filter((action) => !resources.some((on) => isNeeded(action, on))),
    ...resources.filter((on) => !actions.some((action) => isNeeded(action, on))),
  ])
}

/**
 * What the templates no longer grant but a version deployed with the boundary still uses: it stays in
 * the boundary until no stack runs such a version (aws/README.md). The resource is written as the
 * template granted it, with the account and region below, for one stage or `*`.
 */
const STILL_DEPLOYED: Grant[] = []

const TABLES = 'arn:aws:dynamodb:eu-north-1:123456789012:table'

describe('StackBoundary', () => {
  const outside = (action: string, resource: string) =>
    outsideBoundary([{ actions: [action], condition: {}, resources: [resource] }])

  it.each([
    ['dynamodb:GetItem', `${TABLES}/event-table-v3-koekalenteri-dev`],
    ['dynamodb:Query', `${TABLES}/user-table-v2-koekalenteri-prod/index/gsiEmail`],
    ['ses:sendTemplatedEmail', 'arn:aws:ses:eu-north-1:123456789012:template/receipt-koekalenteri-dev-fi'],
  ])('covers %s on %s', (action, resource) => {
    expect(outside(action, resource)).toEqual([])
  })

  it.each([
    ['dynamodb:DeleteTable', `${TABLES}/event-table-v3-koekalenteri-dev`],
    ['dynamodb:*', `${TABLES}/event-table-v3-koekalenteri-dev`],
    ['xdynamodb:GetItem', `${TABLES}/event-table-v3-koekalenteri-dev`],
    ['dynamodb:GetItemX', `${TABLES}/event-table-v3-koekalenteri-dev`],
    ['dynamodb:GetItem', `${TABLES}/event-table-v3-koekalenteri-device`],
    ['dynamodb:GetItem', `x${TABLES}/event-table-v3-koekalenteri-dev`],
    ['dynamodb:GetItem', '*'],
  ])('does not cover %s on %s', (action, resource) => {
    expect(outside(action, resource)).toEqual([`${action} on ${resource}`])
  })

  // A wider pattern still covers every grant, so the comparisons cannot see one.
  it('is limited to these resources', () => {
    const here = 'eu-north-1:123456789012'
    const perStack = (...patterns: string[]) =>
      STAGES.flatMap((stage) => patterns.map((pattern) => pattern.replace('<stack>', `koekalenteri-${stage}`)))
    const bucket = 'arn:aws:s3:::<stack>-event-attachments'
    const parameter = `arn:aws:ssm:${here}:parameter`

    expect(
      listField(isRecord(boundaryDocument) ? boundaryDocument : {}, 'Statement').map((statement) =>
        isRecord(statement) ? [statement.Sid, listField(statement, 'Resource')] : statement
      )
    ).toEqual([
      ['Tables', perStack(`${TABLES}/*-<stack>`, `${TABLES}/*-<stack>/index/*`)],
      ['Attachments', perStack(bucket, `${bucket}/*`)],
      ['Functions', perStack(`arn:aws:lambda:${here}:function:<stack>-*`)],
      ['WebSocketConnections', [`arn:aws:execute-api:${here}:*/*/POST/@connections/*`]],
      ['RumEvents', [`arn:aws:rum:${here}:appmonitor/Koekalenteri-koekalenteri-*`]],
      [
        'SendEmail',
        [
          `arn:aws:ses:${here}:identity/koekalenteri.snj.fi`,
          `arn:aws:ses:${here}:identity/koekalenteri@koekalenteri.snj.fi`,
          `arn:aws:ses:${here}:configuration-set/Koekalenteri`,
          ...perStack(`arn:aws:ses:${here}:template/*-<stack>-*`),
        ],
      ],
      [
        'Parameters',
        [
          `${parameter}/KL_API_URL`,
          `${parameter}/KL_API_UID`,
          `${parameter}/KL_API_PWD`,
          ...perStack(
            `${parameter}/<stack>-KL_INT_API_URL`,
            `${parameter}/<stack>-KL_INT_SSO_URL`,
            `${parameter}/<stack>-PAYTRAIL_MERCHANT_ID`,
            `${parameter}/<stack>-PAYTRAIL_SECRET`
          ),
        ],
      ],
      ['AnyResource', ['*']],
    ])
  })

  // The other direction of the comparison above: a boundary wider than the templates limits nothing.
  it('has no action or resource the templates do not need', () => {
    const granted = STAGES.flatMap((stage) =>
      [...templateRoles(stackTemplate, stage).values()].flatMap((role) => grantsOf(role.statements))
    )

    expect(unneededIn(boundary, [...granted, ...STILL_DEPLOYED])).toEqual([])
  })

  it('needs an action on every resource only for a grant on every resource', () => {
    const action = 'ssm:GetParameters'
    const onAll = [{ actions: [action], condition: {}, resources: ['*'] }]
    const parameter = 'arn:aws:ssm:eu-north-1:123456789012:parameter/KL_API_UID'

    expect(unneededIn(onAll, [{ action, resource: parameter }])).toEqual([action, '*'])
    expect(unneededIn(onAll, [{ action, resource: '*' }])).toEqual([])
  })

  it('covers what a version deployed with it still uses', () => {
    const outsideOf = STILL_DEPLOYED.flatMap(({ action, resource }) => outside(action, resource))

    expect(outsideOf).toEqual([])
  })

  it('lets no role hand out rights or take another role', () => {
    const actions = boundary.flatMap((statement) => statement.actions)

    expect(actions.filter((action) => /^(?:iam|sts|organizations|\*)(?::|$)/i.test(action))).toEqual([])
    expect(actions.filter((action) => action.includes('*'))).toEqual(['amplify:*'])
  })

  // https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html
  it('fits in a managed policy', () => {
    expect(JSON.stringify(boundaryDocument).length).toBeLessThanOrEqual(6144)
  })
})

/** What the deploy role is allowed in IAM on a resource, given the boundary the call sets or the role has. */
const allowedIamActions = (requireBoundary: string | undefined, resource: string, onRole?: string) => {
  const parameters: Record<string, string> = requireBoundary === undefined ? {} : { RequireBoundary: requireBoundary }
  const statements = attachedStatements('DeployRole', deployed(parameters))
  const holds = ({ condition }: PolicyStatement) =>
    Object.keys(condition).length === 0 ||
    (onRole !== undefined &&
      JSON.stringify(condition) === JSON.stringify({ ArnEquals: { 'iam:PermissionsBoundary': onRole } }))
  const allowed = statements
    .filter((statement) => holds(statement) && statement.resources.some((pattern) => covers(pattern, resource)))
    .flatMap(({ actions }) => actions.filter((action) => /^(?:iam:|\*)/i.test(action)))

  return allowed.sort((a, b) => a.localeCompare(b))
}

/** The actions that neither create a role nor change what one may do or who may take it. */
const HARMLESS = [
  'iam:DeleteRole',
  'iam:GetRole',
  'iam:GetRolePolicy',
  'iam:ListAttachedRolePolicies',
  'iam:ListRolePolicies',
  'iam:ListRoles',
  'iam:ListRoleTags',
  'iam:PassRole',
  'iam:TagRole',
  'iam:UntagRole',
]
const LISTS = ['iam:ListPolicies', 'iam:ListRoles']
const CHANGES = [
  'iam:AttachRolePolicy',
  'iam:CreateRole',
  'iam:DeleteRolePolicy',
  'iam:DetachRolePolicy',
  'iam:PutRolePermissionsBoundary',
  'iam:PutRolePolicy',
  'iam:UpdateAssumeRolePolicy',
  'iam:UpdateRole',
  'iam:UpdateRoleDescription',
]
const sorted = (actions: string[]) => [...new Set(actions)].sort((a, b) => a.localeCompare(b))

describe.each(STAGES)('the deploy role on the roles of koekalenteri-%s', (stage) => {
  const role = `${IAM}:role/koekalenteri-${stage}-SomeFunctionRole-1A2B3C4D5E6F`

  it('creates and changes only roles with the boundary when it is required', () => {
    const without = sorted([...HARMLESS, 'iam:ListPolicies'])

    expect(allowedIamActions('true', role)).toEqual(without)
    expect(allowedIamActions('true', role, `${IAM}:policy/Other-koekalenteri-${stage}`)).toEqual(without)
    // Never iam:DeleteRolePermissionsBoundary.
    expect(allowedIamActions('true', role, BOUNDARY)).toEqual(sorted([...without, ...CHANGES]))
  })

  // Until every stack has the boundary, a release from before it still deploys: it changes roles
  // without one, and takes it off those that have it.
  it('requires nothing by default', () => {
    const everything = sorted([...HARMLESS, 'iam:ListPolicies', ...CHANGES, 'iam:DeleteRolePermissionsBoundary'])

    expect(allowedIamActions(undefined, role)).toEqual(everything)
    expect(allowedIamActions('false', role)).toEqual(everything)
  })
})

describe('the deploy role on what limits it', () => {
  it.each([
    BOUNDARY,
    `${IAM}:policy/koekalenteri-github-deploy-iam`,
    `${IAM}:policy/koekalenteri-github-deploy-stack`,
    `${IAM}:role/koekalenteri-github-deploy`,
  ])('cannot change %s', (arn) => {
    expect(allowedIamActions('false', arn)).toEqual(LISTS)
    expect(allowedIamActions('true', arn, BOUNDARY)).toEqual(LISTS)
  })
})
