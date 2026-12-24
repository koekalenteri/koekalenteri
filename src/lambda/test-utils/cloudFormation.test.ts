import { parseTemplate, templateEvaluator } from './cloudFormation'

const template = parseTemplate(`
Parameters:
  StageNameParam:
    Type: String
    Default: prod
Conditions:
  IsProdStage: !Equals [!Ref StageNameParam, prod]
  Unknown: !Not [!Condition IsProdStage]
Resources:
  EventTable:
    Type: AWS::DynamoDB::Table
    Properties:
      TableName: !Join ['-', [event-table, !Ref AWS::StackName]]
  UnnamedRole:
    Type: AWS::IAM::Role
  Topic:
    Type: AWS::SNS::Topic
`)

const evaluate = (yaml: string, parameters?: Record<string, string>) =>
  templateEvaluator(template, 'stack', parameters).evaluate(parseTemplate(`value: ${yaml}`).value)

describe('parseTemplate', () => {
  it('keeps the intrinsics, nested ones too', () => {
    expect(parseTemplate(`a: !Ref X\nb: !Join ['-', [!Ref Y, !Sub '\${Z}']]`)).toEqual({
      a: { Ref: 'X' },
      b: { Join: ['-', [{ Ref: 'Y' }, { Sub: `\${Z}` }]] },
    })
  })

  it.each([
    ['a tag it does not know', 'a: !ImportValue X', /ImportValue/],
    ['YAML that does not parse', 'a: [', /flow/i],
    ['a document that is not a map', '- a', /not a map/],
  ])('refuses %s', (_, text, message) => {
    expect(() => parseTemplate(text)).toThrow(message)
  })
})

describe('templateEvaluator', () => {
  it.each([
    ['!GetAtt EventTable.Arn', 'arn:aws:dynamodb:eu-north-1:123456789012:table/event-table-stack'],
    [`!Sub "\${EventTable.Arn}/index/*"`, 'arn:aws:dynamodb:eu-north-1:123456789012:table/event-table-stack/index/*'],
    ['!Ref UnnamedRole', 'stack-UnnamedRole-1A2B3C4D5E6F'],
    ['!If [IsProdStage, yes, no]', 'yes'],
    ['[!Ref AWS::NoValue, !Ref StageNameParam]', ['prod']],
  ])('works out %s', (yaml, expected) => {
    expect(evaluate(yaml)).toEqual(expected)
  })

  it('takes the parameters given over their defaults', () => {
    expect(evaluate('!If [IsProdStage, yes, no]', { StageNameParam: 'dev' })).toBe('no')
  })

  it.each([
    ['a reference to a type it does not know', '!Ref Topic', /!Ref Topic/],
    ['a reference to nothing', '!Ref Missing', /!Ref Missing/],
    ['an attribute it does not know', '!GetAtt EventTable.StreamArn', /StreamArn/],
    ['a condition it does not know', '!If [Unknown, a, b]', /Unknown is not a condition/],
    ['a !Sub with a map of its own', `!Sub ['\${A}', {A: b}]`, /map of its own/],
  ])('refuses %s', (_, yaml, message) => {
    expect(() => evaluate(yaml)).toThrow(message)
  })
})
