import { covers, coversAction, statementCovers } from './iamMatch'

describe('covers', () => {
  it.each([
    ['*', 'a:b/c'],
    ['table/*-dev', 'table/event-dev'],
    ['table/*', 'table/*-dev'],
    ['a?c', 'abc'],
  ])('%s covers %s', (pattern, value) => {
    expect(covers(pattern, value)).toBe(true)
  })

  it.each([
    ['table/*-dev', 'table/event-device'],
    ['a?c', 'ac'],
    ['a.c', 'abc'],
    ['apps/*', '*'],
    ['Apps', 'apps'],
  ])('%s does not cover %s', (pattern, value) => {
    expect(covers(pattern, value)).toBe(false)
  })
})

it('compares the names of actions without regard to case', () => {
  expect(coversAction('cognito-idp:admin*', 'cognito-idp:AdminGetUser')).toBe(true)
})

it('needs both the action and the resource in a statement', () => {
  const statement = { actions: ['s3:Get*'], condition: {}, resources: ['bucket/*'] }

  expect(statementCovers(statement, 's3:GetObject', 'bucket/a')).toBe(true)
  expect(statementCovers(statement, 's3:PutObject', 'bucket/a')).toBe(false)
  expect(statementCovers(statement, 's3:GetObject', 'other/a')).toBe(false)
})
