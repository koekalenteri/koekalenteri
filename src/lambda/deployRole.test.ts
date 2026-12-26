import type { PolicyStatement } from './test-utils/templateRoles'
import { readdirSync, readFileSync } from 'node:fs'
import { buildTemplate } from './test-utils/builtTemplate'
import { isRecord, parseTemplate, recordField, stringField } from './test-utils/cloudFormation'
import { deployed, deployedPolicy } from './test-utils/deployTemplate'
import { covers, MANAGED_POLICY_LIMIT, statementCovers } from './test-utils/iamMatch'
import { attachedStatements } from './test-utils/templateRoles'

/**
 * What the deploy role of aws/github-deploy-role.yaml, which is deployed by hand, may do in the services
 * whose resource ids AWS generates (KOE-1612), against the resources of the built template, which CI
 * deploys, and the calls of the workflows.
 */
const SERVICES = ['amplify', 'apigateway', 'cognito-identity', 'cognito-idp']

const HERE = 'eu-north-1:123456789012'
const APP = `arn:aws:amplify:${HERE}:apps/d1a2b3c4d5e6f7`
const BRANCH = `${APP}/branches/main`
const JOB = `${BRANCH}/jobs/0000000042`
const IDENTITY_POOL = `arn:aws:cognito-identity:${HERE}:identitypool/eu-north-1:11111111-2222-3333-4444-555555555555`
const USER_POOL = `arn:aws:cognito-idp:${HERE}:userpool/eu-north-1_AbCdEfGhI`
const API_GATEWAY = 'arn:aws:apigateway:eu-north-1::'
const REST_APIS = `${API_GATEWAY}/restapis`
const REST_API = `${REST_APIS}/a1b2c3d4e5`
const WS_APIS = `${API_GATEWAY}/apis`
const WS_API = `${WS_APIS}/a1b2c3d4e5`
const TAGS = `${API_GATEWAY}/tags/arn%3Aaws%3Aapigateway%3Aeu-north-1%3A%3A%2Fapis%2Fa1b2c3d4e5%2Fstages%2Fdev`
/** An action IAM authorizes on no resource is granted only by a statement on every resource. */
const ANY = '*'

/** Actions of a service by the resource they are called on. */
type Needs = Record<string, string>

/** An API Gateway resource is made in its collection, and read, changed and deleted by its own path. */
const apiResource = (collection: string): Needs => ({
  [collection]: 'apigateway: GET POST',
  [`${collection}/x1y2z3`]: 'apigateway: DELETE GET PATCH PUT',
})

/**
 * What CloudFormation calls to create, read, update, delete and list a resource of the type, from the
 * handlers of its schema (https://schema.cloudformation.eu-north-1.amazonaws.com/aws-amplify-app.json and
 * so on), on the resources of the Service Authorization Reference. The actions of other services, and the
 * two in LEFT_OUT, are left out.
 */
const NEEDS: Record<string, Needs> = {
  'AWS::Amplify::App': {
    [ANY]: 'amplify: CreateApp ListApps',
    [APP]: 'amplify: GetApp ListTagsForResource TagResource UntagResource UpdateApp',
  },
  'AWS::Amplify::Branch': {
    [APP]: 'amplify: ListBranches',
    [BRANCH]: 'amplify: CreateBranch DeleteBranch GetBranch ListTagsForResource TagResource UntagResource UpdateBranch',
  },
  'AWS::ApiGateway::Deployment': apiResource(`${REST_API}/deployments`),
  'AWS::ApiGateway::RestApi': {
    [REST_API]: 'apigateway: DELETE GET PATCH PUT UpdateRestApiPolicy',
    [REST_APIS]: 'apigateway: GET POST UpdateRestApiPolicy',
  },
  'AWS::ApiGateway::Stage': { ...apiResource(`${REST_API}/stages`), [TAGS]: 'apigateway: DELETE GET PATCH POST PUT' },
  'AWS::ApiGatewayV2::Api': { ...apiResource(WS_APIS), [TAGS]: 'apigateway: DELETE GET PATCH POST PUT' },
  'AWS::ApiGatewayV2::Integration': apiResource(`${WS_API}/integrations`),
  'AWS::ApiGatewayV2::Route': apiResource(`${WS_API}/routes`),
  'AWS::ApiGatewayV2::RouteResponse': apiResource(`${WS_API}/routes/r1s2t3/routeresponses`),
  'AWS::ApiGatewayV2::Stage': {
    ...apiResource(`${WS_API}/stages`),
    [TAGS]: 'apigateway: TagResource UntagResource',
    [`${WS_API}/stages/dev`]: 'apigateway: TagResource UntagResource',
  },
  'AWS::Cognito::IdentityPool': {
    [ANY]: 'cognito-identity: CreateIdentityPool ListIdentityPools',
    [IDENTITY_POOL]:
      'cognito-identity: DeleteIdentityPool DescribeIdentityPool ListTagsForResource TagResource UntagResource UpdateIdentityPool',
  },
  'AWS::Cognito::IdentityPoolRoleAttachment': {
    [ANY]: 'cognito-identity: SetIdentityPoolRoles',
    [IDENTITY_POOL]: 'cognito-identity: GetIdentityPoolRoles',
  },
  'AWS::Cognito::UserPool': {
    [ANY]: 'cognito-idp: CreateUserPool ListUserPools',
    [USER_POOL]:
      'cognito-idp: AddCustomAttributes DescribeUserPool GetUserPoolMfaConfig ListTagsForResource SetUserPoolMfaConfig TagResource UntagResource UpdateUserPool',
  },
  'AWS::Cognito::UserPoolClient': {
    [USER_POOL]:
      'cognito-idp: CreateUserPoolClient DeleteUserPoolClient DescribeUserPoolClient ListUserPoolClientSecrets ListUserPoolClients UpdateUserPoolClient',
  },
  'AWS::Cognito::UserPoolDomain': {
    [ANY]: 'cognito-idp: DescribeUserPoolDomain',
    [USER_POOL]: 'cognito-idp: CreateUserPoolDomain DeleteUserPoolDomain UpdateUserPoolDomain',
  },
  'AWS::Cognito::UserPoolIdentityProvider': {
    [USER_POOL]:
      'cognito-idp: CreateIdentityProvider DeleteIdentityProvider DescribeIdentityProvider ListIdentityProviders UpdateIdentityProvider',
  },
}

/** In the schemas, but left out of the role on purpose. */
const LEFT_OUT = ['amplify:DeleteApp', 'cognito-idp:DeleteUserPool']

const byName = (a: string, b: string) => a.localeCompare(b)

const grantsOf = (needs: Needs) =>
  Object.entries(needs).flatMap(([resource, text]) => {
    const [service, names] = text.split(': ')
    return names.split(' ').map((name) => ({ action: `${service}:${name}`, resource }))
  })

/** What SAM makes of an AWS::Serverless::Api. A domain or a usage plan would add types of their own. */
const generatedTypes = (...settings: Record<string, unknown>[]) => [
  'AWS::ApiGateway::Deployment',
  'AWS::ApiGateway::RestApi',
  'AWS::ApiGateway::Stage',
  ...(settings.some((api) => 'Domain' in api) ? ['AWS::ApiGateway::DomainName'] : []),
  ...(settings.some((api) => 'UsagePlan' in recordField(api, 'Auth')) ? ['AWS::ApiGateway::UsagePlan'] : []),
]

/** The resource types of these services a deploy of the SAM template makes. */
const deployedTypes = (templateText: string) => {
  const template = parseTemplate(templateText)
  const apiGlobals = recordField(recordField(template, 'Globals'), 'Api')
  const types = Object.values(recordField(template, 'Resources')).flatMap((resource) => {
    const type = isRecord(resource) ? (stringField(resource, 'Type') ?? '') : ''
    if (isRecord(resource) && type === 'AWS::Serverless::Api') {
      return generatedTypes(apiGlobals, recordField(resource, 'Properties'))
    }
    return /^AWS::(?:Amplify|ApiGateway|Cognito|Serverless::(?!Function$))/.test(type) ? [type] : []
  })
  return [...new Set(types)].sort(byName)
}

/** The actions the workflows call themselves, by the resource each acts on. */
const WORKFLOW_CALLS: Record<string, string> = {
  'amplify:GetJob': JOB,
  'amplify:StartJob': JOB,
}

/** The AWS CLI calls to these services in a script, `aws amplify start-job` as `amplify:StartJob`. */
const cliCalls = (script: string) => {
  const calls = script
    .replaceAll(/\\\n\s*/g, ' ')
    .replaceAll(/\$\{\{[^}]*\}\}/g, 'expression')
    .matchAll(
      /\baws +(?:--[\w-]+(?:[= ](?:"[^"]*"|[^\s"-]\S*))? +)*(amplify|apigateway|apigatewayv2|cognito-identity|cognito-idp) +([a-z][a-z\d-]*)/g
    )
  return [...calls].map(([, service, command]) => {
    const name = command.replaceAll(/(?:^|-)([a-z])/g, (_, letter: string) => letter.toUpperCase())
    return `${service}:${name}`
  })
}

/** The same calls in a Node script, where the service and the command are arguments side by side. */
const nodeCalls = (script: string) =>
  [
    ...script.matchAll(/'(amplify|apigateway|apigatewayv2|cognito-identity|cognito-idp)',\s*'([a-z][a-z\d-]*)'/g),
  ].flatMap(([, service, command]) => cliCalls(`aws ${service} ${command}`))

/** The calls written in the workflows and in the Node scripts they run. */
const workflowCalls = () => {
  const directory = '.github/workflows'
  const workflows = readdirSync(directory).map((file) => readFileSync(`${directory}/${file}`, 'utf8'))
  const scripts = new Set(workflows.flatMap((text) => text.match(/\bscripts\/[\w/-]+\.mjs\b/g) ?? []))
  return [...workflows.flatMap(cliCalls), ...[...scripts].flatMap((script) => nodeCalls(readFileSync(script, 'utf8')))]
}

describe('the calls of the workflows', () => {
  it('are all in the map above, and the map has no other', () => {
    expect([...new Set(workflowCalls())].sort(byName)).toEqual(Object.keys(WORKFLOW_CALLS).sort(byName))
  })

  it.each([
    ['aws amplify start-job --app-id x', ['amplify:StartJob']],
    ['aws --region eu-north-1 cognito-idp list-users', ['cognito-idp:ListUsers']],
    ['aws --region="$REGION" --no-cli-pager cognito-idp list-users', ['cognito-idp:ListUsers']],
    ['aws \\\n  --output json \\\n  apigatewayv2 get-apis', ['apigatewayv2:GetApis']],
    [`aws --region \${{ secrets.AWS_REGION }} cognito-idp admin-delete-user`, ['cognito-idp:AdminDeleteUser']],
    ['aws --query "Pools[0].Id" --profile "a b" cognito-identity list-identities', ['cognito-identity:ListIdentities']],
    ['id="$(aws --region x amplify get-job --job-id "$JOB")"', ['amplify:GetJob']],
    ['aws lambda invoke --function-name amplify get-job', []],
  ])('are read from %j', (script, calls) => {
    expect(cliCalls(script)).toEqual(calls)
  })

  it.each([
    [`awsCli('amplify', 'start-job', '--app-id', id)`, ['amplify:StartJob']],
    [`execFile('aws', [\n  'cognito-idp',\n  'list-users',\n])`, ['cognito-idp:ListUsers']],
    [`awsCli('lambda', 'invoke')`, []],
  ])('are read from the Node script %j', (script, calls) => {
    expect(nodeCalls(script)).toEqual(calls)
  })
})

describe('the types of the template', () => {
  it('are all in the table above, and the table has no other', () => {
    expect(deployedTypes(buildTemplate())).toEqual(Object.keys(NEEDS).sort(byName))
  })

  it('include what SAM generates', () => {
    const template = (properties: string) => `
Resources:
  Api:
    Type: AWS::Serverless::Api
    Properties: ${properties}
  Function:
    Type: AWS::Serverless::Function
  Other:
    Type: AWS::Serverless::HttpApi
`
    const generated = ['AWS::ApiGateway::Deployment', 'AWS::ApiGateway::RestApi', 'AWS::ApiGateway::Stage']

    expect(deployedTypes(template('{ StageName: dev }'))).toEqual([...generated, 'AWS::Serverless::HttpApi'])
    expect(deployedTypes(template('{ Domain: {}, Auth: { UsagePlan: {} } }'))).toEqual(
      expect.arrayContaining(['AWS::ApiGateway::DomainName', 'AWS::ApiGateway::UsagePlan'])
    )
  })
})

describe.each(['false', 'true'])('the deploy role with RequireBoundary %s', (requireBoundary) => {
  const parameters = { RequireBoundary: requireBoundary }
  const statements = attachedStatements('DeployRole', deployed(parameters))
  const isAllowed = (action: string, resource: string) =>
    statements.some((statement) => statementCovers(statement, action, resource))
  /** Granted on any resource at all. */
  const isGranted = (action: string) =>
    statements.some(({ actions }) => statementCovers({ actions, condition: {}, resources: [ANY] }, action, ANY))
  const ofServices = (pattern: string) =>
    SERVICES.some((service) => covers(pattern.split(':')[0].toLowerCase(), service))
  const inServices = (statement: PolicyStatement) => statement.actions.some(ofServices)

  it.each(Object.entries(NEEDS))('may do what CloudFormation calls for %s', (_, needs) => {
    const refused = grantsOf(needs).filter(({ action, resource }) => !isAllowed(action, resource))

    expect(refused).toEqual([])
  })

  it('may do what the workflows call themselves', () => {
    const refused = Object.entries(WORKFLOW_CALLS).filter(([action, resource]) => !isAllowed(action, resource))

    expect(refused).toEqual([])
  })

  it('has no wildcard in the actions of these services', () => {
    const wide = statements.flatMap(({ actions }) =>
      actions.filter((action) => /[*?]/.test(action) && ofServices(action))
    )

    expect(wide).toEqual([])
  })

  it('has no other action of these services', () => {
    const needed = new Set([
      ...Object.values(NEEDS)
        .flatMap(grantsOf)
        .map(({ action }) => action),
      ...Object.keys(WORKFLOW_CALLS),
    ])
    const granted = statements.flatMap(({ actions }) => actions.filter(ofServices))

    expect(granted.filter((action) => !needed.has(action))).toEqual([])
  })

  // A wider pattern still covers what is needed, so the comparisons above cannot see one.
  it('is limited to these resources', () => {
    expect([...new Set(statements.filter(inServices).flatMap(({ resources }) => resources))].sort(byName)).toEqual(
      [
        `arn:aws:amplify:${HERE}:apps/*`,
        REST_APIS,
        `${REST_APIS}/*`,
        WS_APIS,
        `${WS_APIS}/*`,
        `${API_GATEWAY}/tags/*`,
        `arn:aws:cognito-identity:${HERE}:identitypool/*`,
        `arn:aws:cognito-idp:${HERE}:userpool/*`,
        '*',
      ].sort(byName)
    )
  })

  it('has on every resource only what IAM authorizes on none', () => {
    const onNone = new Set(
      Object.values(NEEDS)
        .flatMap(grantsOf)
        .filter(({ resource }) => resource === ANY)
        .map(({ action }) => action)
    )
    const onAll = statements
      .filter(({ resources }) => resources.includes(ANY))
      .flatMap(({ actions }) => actions.filter(ofServices))

    expect(onAll.filter((action) => !onNone.has(action))).toEqual([])
  })

  it.each([
    ...LEFT_OUT,
    'cognito-identity:GetCredentialsForIdentity',
    'cognito-identity:GetOpenIdTokenForDeveloperIdentity',
    'cognito-idp:AdminAddUserToGroup',
    'cognito-idp:AdminConfirmSignUp',
    'cognito-idp:AdminCreateUser',
    'cognito-idp:AdminDeleteUser',
    'cognito-idp:AdminGetUser',
    'cognito-idp:AdminInitiateAuth',
    'cognito-idp:AdminLinkProviderForUser',
    'cognito-idp:AdminResetUserPassword',
    'cognito-idp:AdminRespondToAuthChallenge',
    'cognito-idp:AdminSetUserPassword',
    'cognito-idp:AdminUpdateUserAttributes',
    'cognito-idp:CreateUserImportJob',
    'cognito-idp:ListUsers',
    'cognito-idp:ListUsersInGroup',
  ])('may not call %s', (action) => {
    expect(isGranted(action)).toBe(false)
  })

  it.each(['account', 'apikeys', 'clientcertificates', 'domainnames/example.com', 'usageplans', 'vpclinks'])(
    'may not touch /%s of API Gateway',
    (path) => {
      const methods = ['DELETE', 'GET', 'PATCH', 'POST', 'PUT']

      expect(methods.filter((method) => isAllowed(`apigateway:${method}`, `${API_GATEWAY}/${path}`))).toEqual([])
    }
  )

  it.each(['DeployStackPolicy', 'DeployIamPolicy'])('fits %s in a managed policy', (id) => {
    expect(JSON.stringify(deployedPolicy(id, parameters)).length).toBeLessThanOrEqual(MANAGED_POLICY_LIMIT)
  })
})
