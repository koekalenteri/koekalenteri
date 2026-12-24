import type { PolicyStatement } from './test-utils/templateRoles'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseTemplate, recordField, templateEvaluator } from './test-utils/cloudFormation'
import { policyStatements, templateRoles } from './test-utils/templateRoles'

/**
 * The permissions boundary of the stacks' roles (KOE-1612): StackBoundary in
 * aws/github-deploy-role.yaml, which is deployed by hand, against the roles of the built template,
 * which CI deploys, and against what the deploy role itself may do.
 */
execFileSync(process.execPath, ['scripts/build-template.mjs'], { stdio: 'ignore' })

const stackTemplate = readFileSync('dist/template.yaml', 'utf8')
const deployTemplate = parseTemplate(readFileSync('aws/github-deploy-role.yaml', 'utf8'))

const STAGES = ['dev', 'test', 'prod']
const IAM = 'arn:aws:iam::123456789012'
const BOUNDARY = `${IAM}:policy/koekalenteri-stack-boundary`

/** The policy document of a managed policy in the deploy role's template, as deployed with the parameters. */
const deployedPolicy = (id: string, parameters: Record<string, string> = {}) => {
  const { evaluate, resources } = templateEvaluator(deployTemplate, 'koekalenteri-github-deploy', parameters)
  return evaluate(recordField(recordField(resources, id), 'Properties').PolicyDocument)
}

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

const boundary = policyStatements(deployedPolicy('StackBoundary'), 'StackBoundary')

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

describe('StackBoundary', () => {
  it('sees a grant outside it', () => {
    const grant = (action: string, resource: string) =>
      outsideBoundary([{ actions: [action], condition: {}, resources: [resource] }])
    const table = 'arn:aws:dynamodb:eu-north-1:123456789012:table'

    expect(grant('dynamodb:GetItem', `${table}/event-table-v3-koekalenteri-dev`)).toEqual([])
    expect(grant('dynamodb:DeleteTable', `${table}/event-table-v3-koekalenteri-dev`)).toHaveLength(1)
    expect(grant('dynamodb:GetItem', `${table}/other-table`)).toHaveLength(1)
    expect(grant('dynamodb:GetItem', '*')).toHaveLength(1)
    expect(grant('dynamodb:*', `${table}/event-table-v3-koekalenteri-dev`)).toHaveLength(1)
  })

  it('lets no role hand out rights or take another role', () => {
    const actions = boundary.flatMap((statement) => statement.actions)

    expect(actions.filter((action) => /^(?:iam|sts|organizations|\*)(?::|$)/i.test(action))).toEqual([])
    expect(actions.filter((action) => action.includes('*'))).toEqual(['amplify:*'])
  })

  // https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html
  it('fits in a managed policy', () => {
    expect(JSON.stringify(deployedPolicy('StackBoundary')).length).toBeLessThanOrEqual(6144)
  })
})

/** What the deploy role is allowed in IAM on a resource, given the boundary the call sets or the role has. */
const allowedIamActions = (requireBoundary: string | undefined, resource: string, onRole?: string) => {
  const parameters: Record<string, string> = requireBoundary === undefined ? {} : { RequireBoundary: requireBoundary }
  const statements = ['DeployStackPolicy', 'DeployIamPolicy'].flatMap((id) =>
    policyStatements(deployedPolicy(id, parameters), id)
  )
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
