/**
 * Reads a CloudFormation or SAM template as data (KOE-1612): `parseTemplate` keeps every intrinsic
 * function as a one-key object (`!Ref X` is `{ Ref: 'X' }`), and `templateEvaluator` gives a value as
 * the stack would see it, with the parameters given. An intrinsic or a reference it does not know is
 * an error, so nothing is compared half resolved.
 */
import type { YAMLMap, YAMLSeq } from 'yaml'
import { parseDocument } from 'yaml'

type YamlRecord = Record<string, unknown>

const ACCOUNT = '123456789012'
const REGION = 'eu-north-1'

export const isRecord = (value: unknown): value is YamlRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string')

export const stringField = (record: YamlRecord, key: string): string | undefined => {
  const value = record[key]
  return typeof value === 'string' ? value : undefined
}

export const recordField = (record: YamlRecord, key: string): YamlRecord => {
  const value = record[key]
  return isRecord(value) ? value : {}
}

/** A list, or the one value IAM and SAM allow in its place. */
export const listField = (record: YamlRecord, key: string): unknown[] => {
  const value = record[key]
  if (Array.isArray(value)) return value
  return value === undefined ? [] : [value]
}

/**
 * The intrinsics the templates use. A similar list lives in scripts/lib/tables.mjs and
 * e2e/server/routes.mjs; it is not imported from there because the lambda tsconfig has no allowJs, so
 * lint-backend could not type it.
 */
const intrinsicTags = [
  'Ref',
  'Sub',
  'GetAtt',
  'Join',
  'Select',
  'Split',
  'If',
  'Equals',
  'Not',
  'And',
  'Condition',
].flatMap((name) => [
  {
    collection: 'seq' as const,
    identify: (): boolean => false,
    resolve: (value: YAMLMap.Parsed | YAMLSeq.Parsed) => ({ [name]: value.toJSON() }),
    tag: `!${name}`,
  },
  { identify: (): boolean => false, resolve: (value: string) => ({ [name]: value }), tag: `!${name}` },
])

export const parseTemplate = (text: string): YamlRecord => {
  const document = parseDocument(text, { customTags: intrinsicTags })
  // A tag not listed above is only a warning to the parser, which drops it and keeps the argument.
  const [problem] = [...document.errors, ...document.warnings]
  if (problem) throw problem
  const parsed: unknown = document.toJS()
  if (!isRecord(parsed)) throw new Error('template is not a map')
  return parsed
}

/** The resource types whose ARN a policy names, and the property that holds the name. */
const ARN_OF_TYPE: Record<string, { name: string; arn: (name: string) => string }> = {
  'AWS::DynamoDB::Table': {
    arn: (name) => `arn:aws:dynamodb:${REGION}:${ACCOUNT}:table/${name}`,
    name: 'TableName',
  },
  'AWS::IAM::ManagedPolicy': { arn: (name) => `arn:aws:iam::${ACCOUNT}:policy/${name}`, name: 'ManagedPolicyName' },
  'AWS::IAM::Role': { arn: (name) => `arn:aws:iam::${ACCOUNT}:role/${name}`, name: 'RoleName' },
  'AWS::S3::Bucket': { arn: (name) => `arn:aws:s3:::${name}`, name: 'BucketName' },
  'AWS::Serverless::Function': {
    arn: (name) => `arn:aws:lambda:${REGION}:${ACCOUNT}:function:${name}`,
    name: 'FunctionName',
  },
}

export interface TemplateEvaluator {
  /** The value with its intrinsics worked out; `!Ref AWS::NoValue` is left out of its list or map. */
  evaluate: (value: unknown) => unknown
  resources: YamlRecord
}

export const templateEvaluator = (
  template: YamlRecord,
  stackName: string,
  parameters: Record<string, string> = {}
): TemplateEvaluator => {
  const resources = recordField(template, 'Resources')
  const declared = recordField(template, 'Parameters')
  const pseudo: Record<string, string | undefined> = {
    'AWS::AccountId': ACCOUNT,
    'AWS::NoValue': undefined,
    'AWS::Partition': 'aws',
    'AWS::Region': REGION,
    'AWS::StackName': stackName,
  }

  const text = (value: unknown): string => {
    const result = evaluate(value)
    if (typeof result !== 'string') throw new Error(`${JSON.stringify(value)} is not text`)
    return result
  }

  const nameOf = (id: string, resource: YamlRecord): string => {
    const type = stringField(resource, 'Type') ?? ''
    const given = recordField(resource, 'Properties')[ARN_OF_TYPE[type]?.name]
    // CloudFormation names after the stack what the template leaves unnamed.
    return given === undefined ? `${stackName}-${id}-1A2B3C4D5E6F` : text(given)
  }

  const reference = (id: string): string | undefined => {
    if (id in pseudo) return pseudo[id]
    if (id in declared) return parameters[id] ?? text(recordField(declared, id).Default)
    const resource = recordField(resources, id)
    const type = stringField(resource, 'Type') ?? ''
    if (type === 'AWS::ApiGatewayV2::Api') return 'a1b2c3d4e5'
    if (!(type in ARN_OF_TYPE)) throw new Error(`!Ref ${id} is not a reference this check understands`)
    const name = nameOf(id, resource)
    return type === 'AWS::IAM::ManagedPolicy' ? ARN_OF_TYPE[type].arn(name) : name
  }

  const attribute = (path: string): string => {
    const [id, name] = path.split('.')
    const resource = recordField(resources, id)
    const type = stringField(resource, 'Type') ?? ''
    if (name !== 'Arn' || !(type in ARN_OF_TYPE)) {
      throw new Error(`!GetAtt ${path} is not an attribute this check understands`)
    }
    return ARN_OF_TYPE[type].arn(nameOf(id, resource))
  }

  const holds = (id: string): boolean => {
    const equals = recordField(recordField(template, 'Conditions'), id).Equals
    if (!Array.isArray(equals)) throw new Error(`${id} is not a condition this check understands`)
    return text(equals[0]) === text(equals[1])
  }

  const intrinsics: Record<string, (argument: unknown) => unknown> = {
    GetAtt: (path) => attribute(String(path)),
    If: (branches) => {
      if (!Array.isArray(branches)) throw new Error('!If without its branches')
      return evaluate(holds(String(branches[0])) ? branches[1] : branches[2])
    },
    Join: (parts) => {
      if (!Array.isArray(parts) || !Array.isArray(parts[1])) throw new Error('!Join without its list')
      return parts[1].map(text).join(text(parts[0]))
    },
    Ref: (id) => reference(String(id)),
    Sub: (pattern) => {
      if (typeof pattern !== 'string') throw new Error('!Sub with a map of its own')
      return pattern.replaceAll(/\$\{([\w:.]+)\}/g, (_, name: string) =>
        name.includes('.') ? attribute(name) : text({ Ref: name })
      )
    },
  }

  const evaluate = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(evaluate).filter((item) => item !== undefined)
    if (!isRecord(value)) return value
    const [key, ...others] = Object.keys(value)
    if (others.length === 0 && key in intrinsics) return intrinsics[key](value[key])
    return Object.fromEntries(
      Object.entries(value)
        .map(([name, item]) => [name, evaluate(item)])
        .filter(([, item]) => item !== undefined)
    )
  }

  return { evaluate, resources }
}
