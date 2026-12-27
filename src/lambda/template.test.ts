import { existsSync, readdirSync } from 'node:fs'
import { parse } from 'yaml'
import { sesTemplateName } from '../lib/emailTemplate'
import { CONFIG } from './config'
import { createSettlementCallbackUrl } from './lib/payments/paytrail'
import { buildTemplate } from './test-utils/builtTemplate'
import { isGranted, unusedGrants } from './test-utils/dynamoActions'
import { analyzeLambdaUse } from './test-utils/lambdaUse'
import { templateTables } from './test-utils/templateGrants'

/**
 * Adding a lambda used to mean keeping three places in step by hand, and a function present in one
 * and missing from the other surfaced at deploy time or, worse, as a route that answered 404 in
 * production. This compares the two that can disagree: the directories under src/lambda and the
 * CodeUri values in the built template.
 */
const template = buildTemplate()

const handlerDirectories = readdirSync('src/lambda', { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(`src/lambda/${entry.name}/handler.ts`))
  .map((entry) => entry.name)
  .sort()

const matchAll = (pattern: RegExp) => [...template.matchAll(pattern)].map((match) => match[1])

const analysis = analyzeLambdaUse(handlerDirectories.map((dir) => `src/lambda/${dir}/handler.ts`))

// One block per resource, starting at its logical id. A resource line may carry a trailing comment
// (UserLinkTable does).
const resources = template.split(/^ {2}(?=\w+:.*\n {4}Type: )/m)
const resourceName = (block: string) => block.slice(0, block.indexOf(':'))
const resourcesOfType = (type: string) =>
  resources.filter((block) => new RegExp(String.raw`^\w+:.*\n {4}Type: ${type}\s*$`, 'm').test(block))

const unquote = (value: string) => value.replaceAll("'", '')

// KoekalenteriApi's MethodSettings, one per method and path: `GET /dog/{regNo}`.
const methodSettings = [
  ...template.matchAll(/^ {8}- ResourcePath: (.+)\n {10}HttpMethod: (.+)\n((?: {10}.+\n)*)/gm),
].map(([, path, method, settings]) => ({ method: `${unquote(method)} ${unquote(path)}`, settings }))

// Every function's Api events: the route and whether API Gateway asks for a Cognito token first.
const apiEvents = [...template.matchAll(/^ {10}Type: Api\n {10}Properties:\n((?: {12}.+\n)*)/gm)].map(
  ([, properties]) => ({
    route: `${/^ {12}Method: (\S+)$/m.exec(properties)?.[1]} ${/^ {12}Path: (\S+)$/m.exec(properties)?.[1]}`,
    // GET /admin/user carries a trailing comment.
    signedIn: /^ {14}Authorizer: CognitoAuthorizer(?: +#.*)?$/m.test(properties),
  })
)

/** Whether each table's block matches, by logical id. Fails if the split above lost a table. */
const tableFlags = (pattern: RegExp) => {
  const tables = resourcesOfType('AWS::DynamoDB::Table')

  expect(tables.length).toBeGreaterThan(0)
  expect(tables).toHaveLength(template.match(/^ {4}Type: AWS::DynamoDB::Table\s*$/gm)?.length ?? 0)

  return Object.fromEntries(tables.map((block) => [resourceName(block), pattern.test(block)]))
}

/** The tables whose rows can be had again without a backup, and how. */
const rebuildableTables: Record<string, string> = {
  EventStatsTable: 'the nightly run rebuilds the statistics from the registrations',
  WsConnectionsTable: 'the connections expire on their own and mean nothing after a restore',
}

/** The flags a rule for the tables worth restoring expects. Fails if an exception names no table. */
const allButRebuildable = (flags: Record<string, boolean>) => {
  expect(Object.keys(rebuildableTables).filter((name) => !(name in flags))).toEqual([])

  return Object.fromEntries(Object.keys(flags).map((name) => [name, !(name in rebuildableTables)]))
}

describe('template', () => {
  it('has a function for every lambda directory, and nothing else', () => {
    const codeUris = matchAll(/^ {6}CodeUri: lambda\/(\w+)$/gm).sort()

    expect(handlerDirectories.length).toBeGreaterThan(0)
    expect(codeUris).toEqual(handlerDirectories)
  })

  // The build writes these for every function that does not declare its own, so a new lambda gets a
  // retention without anyone remembering to ask for one.
  it('has a log group for every function', () => {
    const functions = matchAll(/^ {2}(\w+):\n {4}Type: AWS::Serverless::Function\s*$/gm).sort()
    const logGroups = matchAll(/^ {2}(\w+)LogGroup:\n {4}Type: AWS::Logs::LogGroup\s*$/gm).sort()

    expect(functions).toHaveLength(handlerDirectories.length)
    // A subset: the API Gateway access log group is in here too, and it belongs to no function.
    expect(functions.filter((name) => !logGroups.includes(name))).toEqual([])
  })

  // An event is copied into test or dev, never into prod (KOE-1471): nothing may name a prod
  // resource, and prod has no function that could receive a copy.
  it('reaches no prod resource from an event copy', () => {
    const functions = template.split(/^ {2}(?=\w+:\n {4}Type: )/m)
    const exporter = functions.find((block) => block.startsWith('ExportEventToStageFunction:')) ?? ''
    const importer = functions.find((block) => block.startsWith('ImportCopiedEventFunction:')) ?? ''
    const importerLogGroup = functions.find((block) => block.startsWith('ImportCopiedEventFunctionLogGroup:')) ?? ''

    expect(template).not.toMatch(/koekalenteri-prod/)
    expect(exporter.match(/function:koekalenteri-\w+-ImportCopiedEvent/g)).toEqual([
      'function:koekalenteri-test-ImportCopiedEvent',
      'function:koekalenteri-dev-ImportCopiedEvent',
    ])
    expect(importer).toMatch(/^ {4}Condition: IsNotProdStage$/m)
    expect(importerLogGroup).toMatch(/^ {4}Condition: IsNotProdStage$/m)
    expect(template).toMatch(/^ {2}IsNotProdStage: !Not \[!Condition IsProdStage\]$/m)
  })

  // The secret every registration, start number and station link is signed with is the stack's SSM
  // parameter, copied unchanged from the Secrets Manager secret it replaced (KOE-1604). A function that
  // resolved anything else would sign links nobody else can open.
  it("signs links with the stack's SSM parameter, and holds no Secrets Manager secret", () => {
    const sources = matchAll(/^ {10}REGISTRATION_EDIT_TOKEN_SECRET: (.+)$/gm)

    expect(sources.length).toBeGreaterThan(0)
    expect(new Set(sources)).toEqual(
      new Set([`!Sub '{{resolve:ssm:\${AWS::StackName}-REGISTRATION_EDIT_TOKEN_SECRET}}'`])
    )
    expect(template).not.toMatch(/secretsmanager/i)
  })

  // A table that holds anything a restore would need gets point-in-time recovery; the data-version
  // table went without it while it held the migration registry (KOE-1597).
  it('has point-in-time recovery on every table but the rebuildable ones', () => {
    const recovery = tableFlags(/^ {8}PointInTimeRecoveryEnabled: true$/m)

    expect(recovery).toEqual(allButRebuildable(recovery))
  })

  // Point-in-time recovery does not outlive its table, so DynamoDB refuses to delete one (KOE-1613),
  // whoever asks: a deploy, a stack delete or the console. To remove a table on purpose, its
  // protection must be switched off by hand first, on a rebuildable table too.
  it('has deletion protection on every table', () => {
    const protection = tableFlags(/^ {6}DeletionProtectionEnabled: true$/m)

    expect(protection).toEqual(Object.fromEntries(Object.keys(protection).map((name) => [name, true])))
  })

  // Renaming a table's logical id or TableName no longer drops its data: the stack gets a new empty
  // table, and the old one stays behind in the account, outside the stack and still protected, to be
  // copied from and removed by hand. A rebuildable table has nothing worth leaving behind, so the
  // comparison is exact and it stays without these.
  it.each(['DeletionPolicy', 'UpdateReplacePolicy'])(
    'has %s: Retain on every table but the rebuildable ones',
    (policy) => {
      const retained = tableFlags(new RegExp(String.raw`^ {4}${policy}: Retain$`, 'm'))

      expect(retained).toEqual(allButRebuildable(retained))
    }
  )

  // An alarm is billed per month whether or not anyone hears it. Before KOE-1602 the 13 alarms of each
  // stack had no action at all, so one in ALARM (the data version drift of 24.10.2026) told nobody.
  // Now test has none, and dev's and prod's notify the stack's alarm topic, when they fire and when
  // they clear.
  it('has alarms outside test only, and every alarm notifies the alarm topic', () => {
    const alarms = resourcesOfType('AWS::CloudWatch::Alarm')
    const missing = (pattern: RegExp) => alarms.filter((block) => !pattern.test(block)).map(resourceName)
    const [topic] = resourcesOfType('AWS::SNS::Topic').filter((block) => block.startsWith('AlarmTopic:'))
    const subscriptions = resourcesOfType('AWS::SNS::Subscription').filter((block) =>
      /^ {6}TopicArn: !Ref AlarmTopic$/m.test(block)
    )

    expect(alarms.length).toBeGreaterThan(0)
    expect(alarms).toHaveLength(template.match(/^ {4}Type: AWS::CloudWatch::Alarm\s*$/gm)?.length ?? 0)
    expect(missing(/^ {4}Condition: IsNotTestStage$/m)).toEqual([])
    expect(missing(/^ {6}AlarmActions:\n {8}- !Ref AlarmTopic$/m)).toEqual([])
    expect(missing(/^ {6}OKActions:\n {8}- !Ref AlarmTopic$/m)).toEqual([])
    expect(template).toMatch(/^ {2}IsNotTestStage: !Not \[!Condition IsTestStage\]$/m)

    expect(topic).toMatch(/^ {4}Condition: IsNotTestStage$/m)
    expect(subscriptions).toHaveLength(1)
    expect(subscriptions[0]).toMatch(/^ {4}Condition: SendsAlarmEmail$/m)
    expect(subscriptions[0]).toMatch(/^ {6}Protocol: email$/m)
    expect(subscriptions[0]).toMatch(/^ {6}Endpoint: !Ref AlarmEmail$/m)
  })

  // dev, test and prod are stacks in one account and region. A metric filter that publishes to a
  // namespace every stack shares writes all three stages into one metric, and each stage's alarm then
  // fires on another stage's log lines (dev's data version drift went to ALARM on prod's drift of
  // 25.10.2026). Each filter publishes under its own stack, and an alarm on a custom metric reads the
  // filter's metric there.
  it('publishes every metric filter under its own stack, and alarms read custom metrics from there', () => {
    const stackNamespace = `!Sub 'KoekalenteriApp/\${AWS::StackName}'`
    const filters = resourcesOfType('AWS::Logs::MetricFilter')
    const published = new Map(
      filters.flatMap((block) =>
        [...block.matchAll(/^ {8}- MetricName: (\w+)\n {10}MetricNamespace: (.+)$/gm)].map(([, metric, namespace]) => [
          metric,
          namespace,
        ])
      )
    )
    const customAlarms = resourcesOfType('AWS::CloudWatch::Alarm').flatMap((block) => {
      const namespace = /^ {6}Namespace: (.+)$/m.exec(block)?.[1] ?? ''
      const metric = /^ {6}MetricName: (\w+)$/m.exec(block)?.[1] ?? ''
      return namespace.startsWith('AWS/') ? [] : [{ alarm: resourceName(block), metric, namespace }]
    })
    const misread = customAlarms.filter(
      ({ metric, namespace }) => namespace !== stackNamespace || published.get(metric) !== namespace
    )

    expect(filters).toHaveLength(template.match(/^ {4}Type: AWS::Logs::MetricFilter\s*$/gm)?.length ?? 0)
    expect(published.size).toBe(template.match(/^ {10}MetricNamespace: /gm)?.length ?? 0)
    expect(published.size).toBeGreaterThan(0)
    expect([...published].filter(([, namespace]) => namespace !== stackNamespace)).toEqual([])
    expect(customAlarms.length).toBeGreaterThan(0)
    expect(misread).toEqual([])
  })

  // MetricsEnabled turns on API Gateway's detailed metrics: five series per method and stack (Count,
  // Latency, IntegrationLatency, 4XXError, 5XXError), each billed as a custom metric for the hours the
  // method has traffic, 10.6 metric-months in September 2026 for one alarm's sake. The stage-level
  // series and a method's throttle work without them, and the function's own AWS/Lambda Invocations
  // counts its calls for free (KOE-1649).
  it('turns on no per-method API metrics, and no alarm reads one', () => {
    const methodAlarms = resourcesOfType('AWS::CloudWatch::Alarm').filter(
      (block) => /^ {6}Namespace: AWS\/ApiGateway$/m.test(block) && /^ {8}- Name: Resource$/m.test(block)
    )

    expect(methodSettings.length).toBeGreaterThan(0)
    expect(
      methodSettings.filter(({ settings }) => /^ {10}MetricsEnabled: true$/m.test(settings)).map(({ method }) => method)
    ).toEqual([])
    expect(methodAlarms.map(resourceName)).toEqual([])
  })

  // A route that needs no sign-in is open to anyone who finds the URL, and one without a bucket of its
  // own falls back to the account-wide default, which every stack in the account shares. The usage
  // plan that looked like a limit never was one: no route asked for its API key (KOE-1620).
  it('throttles every route that needs no sign-in with a bucket of its own', () => {
    const throttled = new Set(
      methodSettings
        .filter(
          ({ settings }) =>
            /^ {10}ThrottlingRateLimit: \d+$/m.test(settings) && /^ {10}ThrottlingBurstLimit: \d+$/m.test(settings)
        )
        .map(({ method }) => method)
    )
    const publicRoutes = apiEvents.filter(({ signedIn }) => !signedIn).map(({ route }) => route)
    const routes = new Set(apiEvents.map(({ route }) => route))

    expect(apiEvents).toHaveLength(template.match(/^ {10}Type: Api$/gm)?.length ?? 0)
    expect(publicRoutes.length).toBeGreaterThan(0)
    expect(publicRoutes.filter((route) => !throttled.has(route))).toEqual([])
    // A bucket left behind by a renamed or removed route throttles nothing.
    expect(
      methodSettings.map(({ method }) => method).filter((method) => method !== '* /*' && !routes.has(method))
    ).toEqual([])
  })

  // Paytrail posts the report to the address the request gave it, so the two have to be one (KOE-1527).
  it('has a route at the address a settlement report is posted to', () => {
    const url = createSettlementCallbackUrl('api.example.com/dev', '{organizerId}', '{settlementId}', '{requestId}')
    const path = decodeURIComponent(new URL(url).pathname).replace('/dev', '')

    expect(apiEvents).toContainEqual({ route: `POST ${path}`, signedIn: false })
  })

  // A data trace logs the bodies, and a settlement report has the payers' names. At INFO the execution
  // log has the path, and with it the single-use id that lets a settlement report in (KOE-1527).
  it('logs no request bodies, and no path of a settlement report', () => {
    expect(methodSettings.filter(({ settings }) => !/^ {10}DataTraceEnabled: false$/m.test(settings))).toEqual([])

    const route = 'POST /payment/settlement/{organizerId}/{settlementId}/{requestId}'
    expect(methodSettings.filter(({ method }) => method === route)).toEqual([
      { method: route, settings: expect.stringMatching(/^ {10}LoggingLevel: ERROR$/m) },
    ])
  })

  it('has no usage plan or API key', () => {
    expect(template).not.toMatch(/usageplan|api-?key/i)
  })

  // SSEEnabled: true encrypts a table with the AWS-managed aws/dynamodb KMS key, and DynamoDB then
  // calls KMS on the table's behalf, each request billed (82 000 in October 2026). False keeps the
  // data encrypted at rest with a key AWS owns, at no charge (KOE-1603).
  it('encrypts every table with the AWS-owned key', () => {
    const ownedKey = tableFlags(/^ {8}SSEEnabled: false$/m)

    expect(ownedKey).toEqual(Object.fromEntries(Object.keys(ownedKey).map((name) => [name, true])))
  })

  // The access logs of the attachment bucket name who fetched what, so their bucket is as closed as the
  // one they describe, and they do not pile up forever (KOE-1624). With ACLs disabled the bucket policy
  // is the only thing that lets the S3 log delivery service write, so it is asserted along with them.
  it('keeps the access logs in an encrypted private bucket with no ACLs, for a year', () => {
    const logsBucket = resources.find((block) => block.startsWith('S3BucketLogs:')) ?? ''
    const logsPolicy = resources.find((block) => block.startsWith('S3BucketLogsPolicy:')) ?? ''

    expect(logsBucket).toMatch(/^ {14}SSEAlgorithm: AES256$/m)
    expect(logsBucket).toMatch(
      /^ {6}PublicAccessBlockConfiguration:\n {8}BlockPublicAcls: true\n {8}BlockPublicPolicy: true\n {8}IgnorePublicAcls: true\n {8}RestrictPublicBuckets: true$/m
    )
    expect(logsBucket).toMatch(/^ {10}- ObjectOwnership: BucketOwnerEnforced$/m)
    expect(logsBucket).toMatch(
      /^ {6}LifecycleConfiguration:\n {8}Rules:\n {10}- Id: OneYearRetentionRule\n {12}Status: Enabled\n {12}ExpirationInDays: 365$/m
    )

    expect(logsPolicy).toMatch(/^ {6}Bucket: !Ref S3BucketLogs$/m)
    expect(logsPolicy).toMatch(/^ {14}Service: logging\.s3\.amazonaws\.com$/m)
  })

  // Only a locally run frontend against dev signs in from localhost, so the other stages' client does
  // not list it (KOE-1618).
  it.each([
    ['CallbackURLs', 'login'],
    ['LogoutURLs', 'logout'],
  ])('lists localhost in %s on dev only, and the hosted addresses on every stage', (property, path) => {
    const [client] = resourcesOfType('AWS::Cognito::UserPoolClient')
    // Every line up to the next property, so an address after a comment or a blank line counts too.
    const list = new RegExp(String.raw`^ {6}${property}:\n((?:(?! {0,6}\w).*\n)*)`, 'm').exec(client)?.[1] ?? ''
    const urls = list.split('\n').filter((line) => !/^\s*(?:#|$)/.test(line))

    expect(urls).toEqual([
      `        - !If [IsDevStage, 'http://localhost:3000/${path}', !Ref AWS::NoValue]`,
      `        - !Join ['', ['https://', !Ref Branch, '.', !GetAtt AmplifyApp.DefaultDomain, '/${path}']]`,
      `        - !Join ['', ['https://', !Ref CustomDomain, '/${path}']]`,
    ])
    expect(template.split('http://localhost')).toHaveLength(3)
    expect(template).toMatch(/^ {2}IsDevStage: !Equals \[!Ref StageNameParam, dev\]$/m)
  })

  it('answers a failed sign-in with one error', () => {
    const [client] = resourcesOfType('AWS::Cognito::UserPoolClient')

    expect(client).toMatch(/^ {6}PreventUserExistenceErrors: ENABLED$/m)
  })

  it('allows an authenticator app as an optional second factor, and no SMS', () => {
    const [pool] = resourcesOfType('AWS::Cognito::UserPool')

    expect(pool).toMatch(/^ {6}MfaConfiguration: OPTIONAL$/m)
    expect(pool).toMatch(/^ {6}EnabledMfas: \[SOFTWARE_TOKEN_MFA\]$/m)
    expect(pool).not.toMatch(/^ {6}SmsConfiguration:/m)
  })

  it('gives the Google provider no identifiers', () => {
    const [provider] = resourcesOfType('AWS::Cognito::UserPoolIdentityProvider')

    expect(provider).toMatch(/^ {6}ProviderName: "Google"$/m)
    expect(provider).not.toMatch(/IdpIdentifiers/)
  })

  // CustomHeaders is a YAML document inside a string, so a mistake in it leaves the template itself
  // valid. The string is parsed here to see that every header is in it (KOE-1619).
  it('serves every frontend response with the security headers', () => {
    const app = resources.find((block) => block.startsWith('AmplifyApp:')) ?? ''
    const customHeaders = /^ {6}CustomHeaders: !Sub \|-\n((?: {8}.*\n)+)/m.exec(app)?.[1] ?? ''

    expect(parse(customHeaders)).toEqual({
      customHeaders: [
        {
          headers: [
            // SendMessageDialog compiles its message preview with Handlebars, which needs 'unsafe-eval'.
            {
              key: 'Content-Security-Policy',
              value: expect.stringContaining("; script-src 'self' 'unsafe-eval'; "),
            },
            { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
            { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
          ],
          pattern: '**',
        },
      ],
    })
  })
})

// A lambda that reaches a table its policies do not grant fails here, not in dev (KOE-1492). The
// code side follows calls from each handler's default export and from the module-level code that
// runs at import (test-utils/lambdaUse.ts); the template side is the function block's DynamoDB
// policies, inline statements and managed policies (test-utils/templateGrants.ts). The first case of
// the kind was the user table: outside prod, sendTemplatedMail asks it who is staff, and a sender
// without the read policy failed on the first mail it sent in test or dev (KOE-1469); that rule is
// one of the paths the walk now finds.
describe('table policies', () => {
  const tables = templateTables(template)

  /** `eventTable` to `EventTable`, and `userTable/index/gsiEmail` to `UserTable/index/gsiEmail`. */
  const grantKey = (useKey: string) => {
    const [key, ...rest] = useKey.split('/')
    const variable = analysis.environmentVariables.get(key)
    const id = variable === undefined ? undefined : tables.environmentVariables.get(variable)
    if (!id) throw new Error(`CONFIG.${key} is not a table the template's Globals name`)
    return [id, ...rest].join('/')
  }

  const usesOf = (name: string, codeUri: string) => {
    const uses = analysis.uses.get(`src/${codeUri}/handler.ts`)
    if (!uses) throw new Error(`${name}: no analysis for ${codeUri}`)
    return uses
  }

  it('grants every function the tables its code reaches', () => {
    const missing: string[] = []
    for (const [name, grants] of tables.functions) {
      for (const [useKey, byAction] of usesOf(name, grants.codeUri)) {
        const key = grantKey(useKey)
        for (const [action, locations] of byAction) {
          if (isGranted(grants.grants, key, action)) continue
          missing.push(`${name} ${action} on ${key} without a policy: ${locations.join(', ')}`)
        }
      }
    }
    expect(missing).toEqual([])
  })

  // The other direction: a grant the code cannot use is a policy nobody can read anything from. Read
  // and write are checked as classes, since the SAM policy templates come in those two sizes.
  it('grants no table a function never reaches', () => {
    const excess: string[] = []
    for (const [name, grants] of tables.functions) {
      const used = new Map<string, Set<string>>()
      for (const [useKey, byAction] of usesOf(name, grants.codeUri))
        used.set(grantKey(useKey), new Set(byAction.keys()))
      for (const { access, table } of unusedGrants(grants.grants, used)) {
        excess.push(`${name} may ${access} ${table} but never does`)
      }
    }
    expect(excess).toEqual([])
  })

  // Anyone can call this route, so its policy is written action by action: the check above would let a
  // policy template through, with its Scan, PutItem and DeleteItem (KOE-1527).
  it('grants the receiver of a settlement report exactly the actions it sends', () => {
    expect(Object.fromEntries(tables.functions.get('ReceiveSettlementReportFunction')?.grants ?? [])).toEqual({
      SettlementTable: new Set(['GetItem', 'UpdateItem']),
      TransactionTable: new Set(['BatchGetItem', 'UpdateItem']),
    })
  })
})

// A variable a function's code reads but its template block does not set is undefined in the deployed
// lambda, and no local test notices: the tests set or stub it. PaymentVerify signed an edit token
// without REGISTRATION_EDIT_TOKEN_SECRET and answered every return from the payment page with an
// error (KOE-1605). CONFIG's reads are left to the table policies above: config.ts runs at import in
// every handler, and its values all fall back to a default.
describe('environment', () => {
  const { functions, globalVariables } = templateTables(template)

  /** Read where nothing in the template sets them, by design. */
  const unset: Record<string, string> = {
    AWS_SAM_LOCAL: 'set by sam local, never in a deployed function',
    NODE_ENV: 'only the tests set it; a deployed function must not take the test fallback',
    PAYTRAIL_API_ENDPOINT: 'the browser tests point it at their fake; deployed, the default is the real one',
    REACT_APP_API_BASE_URL: "the frontend build's; the shared i18n setup reads it, and a lambda has none",
  }

  const readsOf = (codeUri: string) => {
    const reads = new Map<string, string[]>()
    for (const [variable, locations] of analysis.environment.get(`src/${codeUri}/handler.ts`) ?? []) {
      const outside = locations.filter((where) => !where.startsWith('src/lambda/config.ts:'))
      if (outside.length) reads.set(variable, outside)
    }
    return reads
  }

  it('sets every variable a function reads', () => {
    const missing: string[] = []
    for (const [name, { codeUri, environment }] of functions) {
      for (const [variable, locations] of readsOf(codeUri)) {
        if (variable in unset || globalVariables.has(variable) || environment.has(variable)) continue
        missing.push(`${name} reads ${variable} without setting it: ${locations.join(', ')}`)
      }
    }
    expect(missing).toEqual([])
  })

  // The other direction, for the variables the walk sees read: a secret in the environment of a
  // function that never reads it is one more place it can leak from.
  it('sets no variable a function never reads', () => {
    const read = new Set([...functions.values()].flatMap(({ codeUri }) => [...readsOf(codeUri).keys()]))
    const excess: string[] = []
    for (const [name, { codeUri, environment }] of functions) {
      const reads = readsOf(codeUri)
      for (const variable of environment) {
        if (read.has(variable) && !reads.has(variable)) excess.push(`${name} sets ${variable} but never reads it`)
      }
    }
    expect(excess).toEqual([])
  })
})

// Every function that had an SSM or SES grant had it on Resource '*', whatever it used (KOE-1617).
// Each function now gets the actions its code sends and the parameters its code reads, as the walk
// finds them (the SDK commands it builds, and the names it hands getSSMParams), and nothing on every
// resource where the action takes one. A function that starts reading a Paytrail secret through lib
// code fails here, not in an AccessDenied after the deploy.
describe('service policies', () => {
  const { functions } = templateTables(template)

  /** The services whose actions are compared with the SDK commands the walk finds; the others' are not yet. */
  const COMPARED_SERVICES = new Set(['ses', 'ssm'])

  // CreateTemplate and UpdateTemplate take no resource type in the Service Authorization Reference,
  // so `*` is the only resource they can have.
  const WITHOUT_RESOURCE = [
    'PutEmailTemplateFunction ses:createtemplate',
    'PutEmailTemplateFunction ses:updatetemplate',
    'SeedEmailTemplatesFunction ses:createtemplate',
    'SeedEmailTemplatesFunction ses:updatetemplate',
  ]

  const arn = (service: string, resource: string) =>
    `!Sub arn:\${AWS::Partition}:${service}:\${AWS::Region}:\${AWS::AccountId}:${resource}`

  /** IAM matches actions without regard to case; seed-email-templates.yaml writes `ses:createTemplate`. */
  const comparedActions = (actions: string[]) =>
    actions.map((action) => action.toLowerCase()).filter((action) => COMPARED_SERVICES.has(action.split(':')[0]))

  const commandsOf = (codeUri: string) => {
    const commands = new Map<string, string[]>()
    for (const [command, locations] of analysis.commands.get(`src/${codeUri}/handler.ts`) ?? []) {
      for (const action of comparedActions([command])) commands.set(action, locations)
    }
    return commands
  }

  const grantedActions = (statements: { actions: string[] }[]) =>
    new Set(statements.flatMap(({ actions }) => comparedActions(actions)))

  /** The resources of the statements that allow one action. */
  const resourcesOf = (statements: { actions: string[]; resources: string[] }[], action: string) =>
    statements.filter(({ actions }) => comparedActions(actions).includes(action)).flatMap(({ resources }) => resources)

  it('grants every function the SES and SSM actions its code sends', () => {
    const missing: string[] = []
    for (const [name, { codeUri, statements }] of functions) {
      const granted = grantedActions(statements)
      for (const [action, locations] of commandsOf(codeUri)) {
        if (!granted.has(action)) missing.push(`${name} sends ${action} without a policy: ${locations.join(', ')}`)
      }
    }
    expect(missing).toEqual([])
  })

  it('grants no SES or SSM action a function never sends', () => {
    const excess: string[] = []
    for (const [name, { codeUri, statements }] of functions) {
      const sent = commandsOf(codeUri)
      for (const action of grantedActions(statements)) {
        if (!sent.has(action)) excess.push(`${name} may ${action} but never does`)
      }
    }
    expect(excess).toEqual([])
  })

  it('grants every function the SSM parameters its code reads, and no other', () => {
    const differences: string[] = []
    for (const [name, { codeUri, statements }] of functions) {
      const granted = new Set(resourcesOf(statements, 'ssm:getparameters'))
      const read = analysis.parameters.get(`src/${codeUri}/handler.ts`) ?? new Map<string, string[]>()
      const readArns = new Set<string>()
      for (const [parameter, locations] of read) {
        const parameterArn = arn('ssm', `parameter/${parameter}`)
        readArns.add(parameterArn)
        if (!granted.has(parameterArn)) {
          differences.push(`${name} reads ${parameter} without a policy: ${locations.join(', ')}`)
        }
      }
      for (const resource of granted) {
        if (!readArns.has(resource)) differences.push(`${name} may read ${resource} but never does`)
      }
    }
    expect(differences).toEqual([])
  })

  it('grants nothing on every resource, but the actions that take no resource', () => {
    const everywhere = [...functions].flatMap(([name, { statements }]) =>
      statements
        .filter(({ resources }) => resources.includes('*'))
        .flatMap(({ actions }) => actions.map((action) => `${name} ${action.toLowerCase()}`))
    )
    expect(WITHOUT_RESOURCE.filter((grant) => !everywhere.includes(grant))).toEqual([])
    expect(everywhere.filter((grant) => !WITHOUT_RESOURCE.includes(grant))).toEqual([])
  })

  // What sendTemplatedMail (lib/email.ts) sends with, from the names it builds: the sender
  // CONFIG.emailFrom, the stack's own templates (sesTemplateName) and CONFIG.emailConfigurationSet.
  // SES authorizes against the address when it is verified as an identity of its own and against its
  // domain otherwise, so both are granted.
  it('lets every sender send only from the sender address, with the stack templates and the configuration set', () => {
    const domain = CONFIG.emailFrom.slice(CONFIG.emailFrom.indexOf('@') + 1)
    const expected = [
      arn('ses', `identity/${domain}`),
      arn('ses', `identity/${CONFIG.emailFrom}`),
      arn('ses', `template/${sesTemplateName('*', `\${AWS::StackName}`, '*')}`),
      arn('ses', `configuration-set/${CONFIG.emailConfigurationSet}`),
    ].sort()
    const senders = [...functions].filter(([, { codeUri }]) => commandsOf(codeUri).has('ses:sendtemplatedemail'))
    const differing = senders
      .map(([name, { statements }]) => ({
        name,
        resources: [...new Set(resourcesOf(statements, 'ses:sendtemplatedemail'))].sort(),
      }))
      .filter(({ resources }) => resources.join() !== expected.join())

    expect(senders.length).toBeGreaterThan(0)
    expect(differing).toEqual([])
  })

  // The bounces and complaints reach SesNotification only from the configuration set the mail is sent with.
  it('takes the SES events from the configuration set the senders use', () => {
    const [destination] = resourcesOfType('AWS::SES::ConfigurationSetEventDestination')

    expect(/^ {6}ConfigurationSetName: (.+)$/m.exec(destination)?.[1]).toBe(CONFIG.emailConfigurationSet)
  })
})
