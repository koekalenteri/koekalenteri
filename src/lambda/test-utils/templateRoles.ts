/**
 * Every IAM role a deploy of the built SAM template creates, with its permissions boundary and what its
 * policies grant (KOE-1612): the roles written out in the template, and the ones SAM generates for a
 * function and for its ScheduleV2 events. A resource, event or policy this does not know is an error,
 * since it could bring a role or a grant nobody compared.
 */
import type { TemplateEvaluator } from './cloudFormation'
import {
  isRecord,
  isStringArray,
  listField,
  parseTemplate,
  recordField,
  stringField,
  templateEvaluator,
} from './cloudFormation'
import { POLICY_TEMPLATES } from './templateGrants'

export interface PolicyStatement {
  actions: string[]
  /** The condition operators, `{ ArnEquals: { key: value } }`; empty without a condition. */
  condition: Record<string, unknown>
  resources: string[]
}

interface TemplateRole {
  boundary: unknown
  statements: PolicyStatement[]
}

/** What AWS's own policies allow; https://docs.aws.amazon.com/aws-managed-policy/latest/reference/ has them. */
const AWS_MANAGED_POLICIES: Record<string, string[]> = {
  'arn:aws:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs': [
    'logs:CreateLogGroup',
    'logs:CreateLogStream',
    'logs:DescribeLogGroups',
    'logs:DescribeLogStreams',
    'logs:FilterLogEvents',
    'logs:GetLogEvents',
    'logs:PutLogEvents',
  ],
  'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole': [
    'logs:CreateLogGroup',
    'logs:CreateLogStream',
    'logs:PutLogEvents',
  ],
}

const S3_READ = [
  's3:GetBucketLocation',
  's3:GetLifecycleConfiguration',
  's3:GetObject',
  's3:GetObjectVersion',
  's3:ListBucket',
]

/** SAM's S3 policy templates: the statements for a bucket's ARN, as policy_templates.json has them. */
const S3_POLICY_TEMPLATES: Record<string, (bucket: string) => PolicyStatement[]> = {
  S3FullAccessPolicy: (bucket) => [
    {
      actions: [
        's3:DeleteObject',
        's3:DeleteObjectTagging',
        's3:DeleteObjectVersionTagging',
        's3:GetObject',
        's3:GetObjectAcl',
        's3:GetObjectTagging',
        's3:GetObjectVersion',
        's3:GetObjectVersionTagging',
        's3:PutObject',
        's3:PutObjectAcl',
        's3:PutObjectTagging',
        's3:PutObjectVersionTagging',
      ],
      condition: {},
      resources: [`${bucket}/*`],
    },
    {
      actions: [
        's3:GetBucketLocation',
        's3:GetLifecycleConfiguration',
        's3:ListBucket',
        's3:PutLifecycleConfiguration',
      ],
      condition: {},
      resources: [bucket],
    },
  ],
  S3ReadPolicy: (bucket) => [{ actions: S3_READ, condition: {}, resources: [bucket, `${bucket}/*`] }],
}

/** The statements of a policy document, evaluated. Only `Allow` with `Action` and `Resource` is read. */
export const policyStatements = (document: unknown, where: string): PolicyStatement[] => {
  if (!isRecord(document)) throw new Error(`${where}: the policy document is not a map`)
  return listField(document, 'Statement').map((statement) => {
    if (!isRecord(statement) || statement.Effect !== 'Allow') throw new Error(`${where}: a statement that is not Allow`)
    const actions = listField(statement, 'Action')
    const resources = listField(statement, 'Resource')
    if (!isStringArray(actions) || !isStringArray(resources) || !actions.length || !resources.length) {
      throw new Error(`${where}: a statement without its actions or resources`)
    }
    return { actions, condition: recordField(statement, 'Condition'), resources }
  })
}

const managedPolicy = (arn: unknown, where: string): PolicyStatement => {
  const actions = AWS_MANAGED_POLICIES[String(arn)]
  if (!actions) throw new Error(`${where}: ${String(arn)} is not a managed policy this check knows`)
  return { actions, condition: {}, resources: ['*'] }
}

/** One entry of a function's `Policies` list. */
const functionPolicy = (policy: unknown, { evaluate, resources }: TemplateEvaluator, where: string) => {
  if (!isRecord(policy)) throw new Error(`${where}: a policy that is not a map`)
  if ('Statement' in policy) return policyStatements(evaluate(policy), where)
  const [name] = Object.keys(policy)
  if (name === 'Ref') {
    const managed = recordField(resources, stringField(policy, 'Ref') ?? '')
    return policyStatements(evaluate(recordField(managed, 'Properties').PolicyDocument), `${where} ${policy.Ref}`)
  }
  if (name === 'CloudWatchPutMetricPolicy') {
    return [{ actions: ['cloudwatch:PutMetricData'], condition: {}, resources: ['*'] }]
  }
  if (name in POLICY_TEMPLATES) {
    const table = evaluate({ GetAtt: `${stringField(recordField(recordField(policy, name), 'TableName'), 'Ref')}.Arn` })
    const actions = POLICY_TEMPLATES[name].map((action) => `dynamodb:${action}`)
    return [{ actions, condition: {}, resources: [`${table}`, `${table}/index/*`] }]
  }
  if (name in S3_POLICY_TEMPLATES) {
    const bucket = evaluate({
      GetAtt: `${stringField(recordField(recordField(policy, name), 'BucketName'), 'Ref')}.Arn`,
    })
    return S3_POLICY_TEMPLATES[name](`${bucket}`)
  }
  throw new Error(`${where}: ${name} is not a policy this check understands`)
}

/**
 * The properties of a function, or of the Globals' functions, that are read here or bring neither a
 * role nor a grant. Others do: `Tracing`, `DeadLetterQueue`, `DeploymentPreference`, `VpcConfig`, `Role`.
 */
const FUNCTION_PROPERTIES = new Set([
  'CodeUri',
  'Environment',
  'Events',
  'FunctionName',
  'Handler',
  'MemorySize',
  'PermissionsBoundary',
  'Policies',
  'Runtime',
  'Tags',
  'Timeout',
])

/** The same for a ScheduleV2 event, whose `DeadLetterConfig` grants and `RoleArn` replaces the role. */
const SCHEDULE_PROPERTIES = new Set([
  'Description',
  'FlexibleTimeWindow',
  'Name',
  'PermissionsBoundary',
  'ScheduleExpression',
  'State',
])

/** The same for an SNS event, whose `SqsSubscription` grants the function a queue. */
const SNS_PROPERTIES = new Set(['FilterPolicy', 'FilterPolicyScope', 'Region', 'Topic'])

const refuseOtherProperties = (properties: Record<string, unknown>, known: ReadonlySet<string>, where: string) => {
  const other = Object.keys(properties).find((name) => !known.has(name))
  if (other) throw new Error(`${where}: ${other} is not a property this check knows`)
}

const functionRoles = (
  id: string,
  properties: Record<string, unknown>,
  boundary: unknown,
  evaluator: TemplateEvaluator
) => {
  refuseOtherProperties(properties, FUNCTION_PROPERTIES, id)
  const roles = new Map<string, TemplateRole>()
  const statements = listField(properties, 'Policies').flatMap((policy) => functionPolicy(policy, evaluator, id))
  roles.set(`${id}Role`, {
    boundary: evaluator.evaluate(properties.PermissionsBoundary ?? boundary),
    statements: [managedPolicy('arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole', id), ...statements],
  })
  for (const [name, event] of Object.entries(recordField(properties, 'Events'))) {
    const type = isRecord(event) ? stringField(event, 'Type') : undefined
    // None of an Api event's properties brings a role or a grant.
    if (type === 'Api') continue
    if (!isRecord(event) || (type !== 'ScheduleV2' && type !== 'SNS')) {
      throw new Error(`${id}: ${type} is not an event this check knows`)
    }
    const eventProperties = recordField(event, 'Properties')
    if (type === 'SNS') {
      refuseOtherProperties(eventProperties, SNS_PROPERTIES, `${id} ${name}`)
      continue
    }
    refuseOtherProperties(eventProperties, SCHEDULE_PROPERTIES, `${id} ${name}`)
    // SAM hands this role no boundary of the function's or the Globals'.
    roles.set(`${id}${name}Role`, {
      boundary: evaluator.evaluate(eventProperties.PermissionsBoundary),
      statements: [
        {
          actions: ['lambda:InvokeFunction'],
          condition: {},
          resources: [String(evaluator.evaluate({ GetAtt: `${id}.Arn` }))],
        },
      ],
    })
  }
  return roles
}

/** The inline policies of a role written out in a template. */
const inlineStatements = (id: string, role: Record<string, unknown>, { evaluate }: TemplateEvaluator) =>
  listField(role, 'Policies').flatMap((policy) =>
    policyStatements(isRecord(policy) ? evaluate(policy.PolicyDocument) : undefined, id)
  )

const writtenRole = (id: string, properties: Record<string, unknown>, evaluator: TemplateEvaluator): TemplateRole => ({
  boundary: evaluator.evaluate(properties.PermissionsBoundary),
  statements: [
    ...listField(properties, 'ManagedPolicyArns').map((arn) => managedPolicy(evaluator.evaluate(arn), id)),
    ...inlineStatements(id, properties, evaluator),
  ],
})

/** The roles of the stack `koekalenteri-<stage>` by logical id, as the built template makes them. */
export const templateRoles = (templateText: string, stage: string): Map<string, TemplateRole> => {
  const template = parseTemplate(templateText)
  const evaluator = templateEvaluator(template, `koekalenteri-${stage}`, { StageNameParam: stage })
  const globals = recordField(recordField(template, 'Globals'), 'Function')
  refuseOtherProperties(globals, FUNCTION_PROPERTIES, 'Globals')
  const roles = new Map<string, TemplateRole>()
  for (const [id, resource] of Object.entries(evaluator.resources)) {
    if (!isRecord(resource)) throw new Error(`${id} is not a map`)
    const type = stringField(resource, 'Type') ?? ''
    const properties = recordField(resource, 'Properties')
    if (type === 'AWS::Serverless::Function') {
      for (const [name, role] of functionRoles(id, properties, globals.PermissionsBoundary, evaluator))
        roles.set(name, role)
    } else if (type === 'AWS::IAM::Role') {
      roles.set(id, writtenRole(id, properties, evaluator))
    } else if (
      /^AWS::(?:Serverless|IAM)::/.test(type) &&
      !['AWS::IAM::ManagedPolicy', 'AWS::Serverless::Api'].includes(type)
    ) {
      throw new Error(`${id}: ${type} may bring a role this check does not see`)
    }
    // It would grant to a role from outside the role's own block.
    if (type === 'AWS::IAM::ManagedPolicy' && 'Roles' in properties) {
      throw new Error(`${id}: a managed policy that names its roles`)
    }
    if ('Connectors' in resource) throw new Error(`${id}: a connector grants what this check does not see`)
  }
  return roles
}

/**
 * What a role written out in a plain CloudFormation template is granted there: its inline policies and
 * every managed policy whose `Roles` name it.
 */
export const attachedStatements = (roleId: string, evaluator: TemplateEvaluator): PolicyStatement[] => {
  const { evaluate, resources } = evaluator
  const role = recordField(recordField(resources, roleId), 'Properties')
  if ('ManagedPolicyArns' in role) throw new Error(`${roleId}: a managed policy attached by its ARN`)
  const roleName = evaluate({ Ref: roleId })
  const managed = Object.entries(resources).flatMap(([id, resource]) => {
    const type = isRecord(resource) ? stringField(resource, 'Type') : undefined
    if (type === 'AWS::IAM::Policy' || type === 'AWS::IAM::RolePolicy') {
      throw new Error(`${id}: ${type} is not a policy this check understands`)
    }
    if (!isRecord(resource) || type !== 'AWS::IAM::ManagedPolicy') return []
    const properties = recordField(resource, 'Properties')
    const roles = listField(properties, 'Roles').map(evaluate)
    return roles.includes(roleName) ? policyStatements(evaluate(properties.PolicyDocument), id) : []
  })
  return [...inlineStatements(roleId, role, evaluator), ...managed]
}
