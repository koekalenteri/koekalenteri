import { parseTemplate, templateEvaluator } from './cloudFormation'
import { attachedStatements, templateRoles } from './templateRoles'

const ARN = 'arn:aws'
const HERE = 'eu-north-1:123456789012'
const TABLE = `${ARN}:dynamodb:${HERE}:table/event-table-koekalenteri-dev`
const BUCKET = `${ARN}:s3:::koekalenteri-dev-files`
const BOUNDARY = `${ARN}:iam::123456789012:policy/limit`

interface Shapes {
  /** Lines of the function's properties, beside its CodeUri. */
  readonly properties?: string
  readonly globals?: string
  readonly resources?: string
}

const template = ({ properties = '', globals = '', resources = '' }: Shapes) => `
Globals:
  Function:
    Timeout: 60
    PermissionsBoundary: !Sub arn:aws:iam::\${AWS::AccountId}:policy/limit
${globals}
Parameters:
  StageNameParam:
    Type: String
    Default: prod
Resources:
  EventTable:
    Type: AWS::DynamoDB::Table
    Properties:
      TableName: !Join ['-', [event-table, !Ref AWS::StackName]]
  FileBucket:
    Type: AWS::S3::Bucket
    Properties:
      BucketName: !Join ['-', [!Ref AWS::StackName, files]]
  ReadPolicy:
    Type: AWS::IAM::ManagedPolicy
    Properties:
      ManagedPolicyName: !Sub 'Read-\${AWS::StackName}'
      PolicyDocument:
        Statement:
          - Effect: Allow
            Action: dynamodb:GetItem
            Resource: !GetAtt EventTable.Arn
${resources}
  OneFunction:
    Type: AWS::Serverless::Function
    Properties:
      CodeUri: lambda/OneFunction
${properties}
`

const rolesOf = (shapes: Shapes) => Object.fromEntries(templateRoles(template(shapes), 'dev'))
const statement = (actions: string[], resources: string[], condition = {}) => ({ actions, condition, resources })

const LOGS = statement(['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'], ['*'])
const READ = ['BatchGetItem', 'DescribeTable', 'GetItem', 'Query', 'Scan']
const WRITE = ['BatchWriteItem', 'PutItem', 'UpdateItem']
const CRUD = [...READ, 'BatchWriteItem', 'ConditionCheckItem', 'DeleteItem', 'PutItem', 'UpdateItem']
const dynamo = (actions: string[]) =>
  statement(
    actions.map((action) => `dynamodb:${action}`),
    [TABLE, `${TABLE}/index/*`]
  )

describe('templateRoles', () => {
  it("gives a function's role the Globals' boundary and the log actions", () => {
    expect(rolesOf({})).toEqual({ OneFunctionRole: { boundary: BOUNDARY, statements: [LOGS] } })
  })

  it("prefers the function's own boundary", () => {
    expect(rolesOf({ properties: '      PermissionsBoundary: own' }).OneFunctionRole.boundary).toBe('own')
  })

  it.each([
    [
      'an inline document',
      `        - Version: "2012-10-17"
          Statement:
            - Effect: Allow
              Action: [ssm:GetParameter, ssm:GetParameters]
              Resource: '*'
              Condition:
                Bool:
                  aws:SecureTransport: 'true'`,
      [statement(['ssm:GetParameter', 'ssm:GetParameters'], ['*'], { Bool: { 'aws:SecureTransport': 'true' } })],
    ],
    ['a managed policy', '        - !Ref ReadPolicy', [statement(['dynamodb:GetItem'], [TABLE])]],
    [
      'CloudWatchPutMetricPolicy',
      '        - CloudWatchPutMetricPolicy: {}',
      [statement(['cloudwatch:PutMetricData'], ['*'])],
    ],
    ['DynamoDBReadPolicy', '        - DynamoDBReadPolicy:\n            TableName: !Ref EventTable', [dynamo(READ)]],
    ['DynamoDBWritePolicy', '        - DynamoDBWritePolicy:\n            TableName: !Ref EventTable', [dynamo(WRITE)]],
    ['DynamoDBCrudPolicy', '        - DynamoDBCrudPolicy:\n            TableName: !Ref EventTable', [dynamo(CRUD)]],
    [
      'S3ReadPolicy',
      '        - S3ReadPolicy:\n            BucketName: !Ref FileBucket',
      [
        statement(
          [
            's3:GetBucketLocation',
            's3:GetLifecycleConfiguration',
            's3:GetObject',
            's3:GetObjectVersion',
            's3:ListBucket',
          ],
          [BUCKET, `${BUCKET}/*`]
        ),
      ],
    ],
    [
      'S3FullAccessPolicy',
      '        - S3FullAccessPolicy:\n            BucketName: !Ref FileBucket',
      [
        statement(
          [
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
          [`${BUCKET}/*`]
        ),
        statement(
          ['s3:GetBucketLocation', 's3:GetLifecycleConfiguration', 's3:ListBucket', 's3:PutLifecycleConfiguration'],
          [BUCKET]
        ),
      ],
    ],
  ])('reads %s', (_, policy, expected) => {
    expect(rolesOf({ properties: `      Policies:\n${policy}` }).OneFunctionRole.statements).toEqual([
      LOGS,
      ...expected,
    ])
  })

  it('gives a schedule a role of its own, with only the boundary the event names', () => {
    const schedule = (boundary: string) =>
      rolesOf({
        properties: `      Events:
        Request:
          Type: Api
        Notice:
          Type: SNS
          Properties:
            Topic: some-topic
        Nightly:
          Type: ScheduleV2
          Properties:
${boundary}
            ScheduleExpression: rate(1 day)`,
      })
    const statements = [
      statement(
        ['lambda:InvokeFunction'],
        [`${ARN}:lambda:${HERE}:function:koekalenteri-dev-OneFunction-1A2B3C4D5E6F`]
      ),
    ]

    expect(schedule('')).toEqual({
      OneFunctionNightlyRole: { boundary: undefined, statements },
      OneFunctionRole: { boundary: BOUNDARY, statements: [LOGS] },
    })
    expect(schedule('            PermissionsBoundary: own').OneFunctionNightlyRole.boundary).toBe('own')
  })

  it('reads a role written out in the template, with only the boundary it names', () => {
    const { PushRole } = rolesOf({
      resources: `  PushRole:
    Type: AWS::IAM::Role
    Properties:
      ManagedPolicyArns:
        - !Sub arn:\${AWS::Partition}:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs
      Policies:
        - PolicyName: Events
          PolicyDocument:
            Statement:
              - Effect: Allow
                Action: rum:PutRumEvents
                Resource: !Sub 'arn:aws:rum:\${AWS::Region}:\${AWS::AccountId}:appmonitor/\${StageNameParam}'`,
    })

    expect(PushRole).toEqual({
      boundary: undefined,
      statements: [
        statement(
          [
            'logs:CreateLogGroup',
            'logs:CreateLogStream',
            'logs:DescribeLogGroups',
            'logs:DescribeLogStreams',
            'logs:FilterLogEvents',
            'logs:GetLogEvents',
            'logs:PutLogEvents',
          ],
          ['*']
        ),
        statement(['rum:PutRumEvents'], [`${ARN}:rum:${HERE}:appmonitor/dev`]),
      ],
    })
  })

  const policy = (text: string): Shapes => ({ properties: `      Policies:\n        - ${text}` })
  const event = (text: string): Shapes => ({ properties: `      Events:\n        One: ${text}` })
  const resource = (type: string, properties = '{}'): Shapes => ({
    resources: `  Other:\n    Type: ${type}\n    Properties: ${properties}`,
  })

  it.each<[string, Shapes, RegExp]>([
    ['a role of its own', { properties: '      Role: some-arn' }, /Role is not a property/],
    ['tracing', { properties: '      Tracing: Active' }, /Tracing is not a property/],
    ['tracing in the Globals', { globals: '    Tracing: Active' }, /Globals: Tracing/],
    ['a dead letter queue', { properties: '      DeadLetterQueue: {}' }, /DeadLetterQueue is not a property/],
    [
      'a deployment preference',
      { properties: '      AutoPublishAlias: live\n      DeploymentPreference: {}' },
      /AutoPublishAlias is not a property/,
    ],
    ['an event it does not know', event('{Type: SQS}'), /SQS is not an event/],
    [
      'a schedule with a dead letter queue',
      event('{Type: ScheduleV2, Properties: {DeadLetterConfig: {Type: SQS}}}'),
      /One: DeadLetterConfig is not a property/,
    ],
    [
      'a topic that reaches the function through a queue',
      event('{Type: SNS, Properties: {Topic: !Ref EventTable, SqsSubscription: true}}'),
      /One: SqsSubscription is not a property/,
    ],
    ['a policy that is not a map', policy('AmazonS3FullAccess'), /not a map/],
    ['a SAM policy template it does not know', policy('SQSPollerPolicy: {}'), /SQSPollerPolicy is not a policy/],
    ['a Ref to no managed policy', policy('!Ref EventTable'), /not a map/],
    ['a policy template naming no table', policy('DynamoDBReadPolicy: {TableName: some-table}'), /undefined/],
    [
      'a statement that is not Allow',
      policy("Statement: [{Effect: Deny, Action: 's3:*', Resource: '*'}]"),
      /that is not Allow/,
    ],
    [
      'a statement without its actions',
      policy("Statement: [{Effect: Allow, NotAction: 's3:*', Resource: '*'}]"),
      /without its actions or resources/,
    ],
    [
      'a statement without its resources',
      policy("Statement: [{Effect: Allow, Action: 's3:*', NotResource: '*'}]"),
      /without its actions or resources/,
    ],
    [
      'an AWS managed policy it does not know',
      resource('AWS::IAM::Role', '{ManagedPolicyArns: [arn:aws:iam::aws:policy/ReadOnlyAccess]}'),
      /ReadOnlyAccess is not a managed policy/,
    ],
    ['a managed policy that names its roles', resource('AWS::IAM::ManagedPolicy', '{Roles: [a]}'), /names its roles/],
    ['another IAM resource', resource('AWS::IAM::RolePolicy'), /may bring a role/],
    ['another SAM resource', resource('AWS::Serverless::StateMachine'), /may bring a role/],
    ['a connector', { resources: '  Other:\n    Type: AWS::SNS::Topic\n    Connectors: {}' }, /a connector grants/],
    ['a resource that is not a map', { resources: '  Other: text' }, /Other is not a map/],
  ])('refuses %s', (_, shapes, message) => {
    expect(() => rolesOf(shapes)).toThrow(message)
  })
})

describe('attachedStatements', () => {
  const allow = (action: string) => `{Statement: [{Effect: Allow, Action: '${action}', Resource: '*'}]}`
  const statementsOf = (role: string, others = '') =>
    attachedStatements(
      'DeployRole',
      templateEvaluator(
        parseTemplate(`
Resources:
  DeployRole:
    Type: AWS::IAM::Role
    Properties: ${role}
  Attached:
    Type: AWS::IAM::ManagedPolicy
    Properties: {Roles: [!Ref DeployRole], PolicyDocument: ${allow('a:Attached')}}
  Loose:
    Type: AWS::IAM::ManagedPolicy
    Properties: {PolicyDocument: ${allow('a:Loose')}}
${others}`),
        'stack'
      )
    ).flatMap(({ actions }) => actions)

  it('reads the inline policies and every managed policy that names the role', () => {
    const inline = `{RoleName: deploy, Policies: [{PolicyName: p, PolicyDocument: ${allow('a:Inline')}}]}`
    const byName = `  ByName:
    Type: AWS::IAM::ManagedPolicy
    Properties: {Roles: [deploy], PolicyDocument: ${allow('a:ByName')}}`

    expect(statementsOf(inline, byName)).toEqual(['a:Inline', 'a:Attached', 'a:ByName'])
  })

  it.each([
    ['a policy attached by its ARN', '{ManagedPolicyArns: [some-arn]}', '', /attached by its ARN/],
    ['an AWS::IAM::Policy', '{}', '  Other:\n    Type: AWS::IAM::Policy', /AWS::IAM::Policy is not/],
    ['an AWS::IAM::RolePolicy', '{}', '  Other:\n    Type: AWS::IAM::RolePolicy', /AWS::IAM::RolePolicy is not/],
  ])('refuses %s', (_, role, others, message) => {
    expect(() => statementsOf(role, others)).toThrow(message)
  })
})
