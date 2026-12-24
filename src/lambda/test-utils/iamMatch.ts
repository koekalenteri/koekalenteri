/** Compares IAM policy patterns with actions and resources, for the tests of the templates in aws/. */
import type { PolicyStatement } from './templateRoles'

/**
 * Whether an IAM pattern covers a value. The value may be a pattern itself: its wildcards are compared
 * as plain characters, which only another wildcard covers.
 */
export const covers = (pattern: string, value: string) =>
  new RegExp(
    `^${pattern
      .replaceAll(/[$()+.[\\\]^{|}]/g, String.raw`\$&`)
      .replaceAll('*', '.*')
      .replaceAll('?', '.')}$`
  ).test(value)

/** IAM reads action names without regard to case, resources as written. */
export const coversAction = (pattern: string, action: string) => covers(pattern.toLowerCase(), action.toLowerCase())

export const statementCovers = (statement: PolicyStatement, action: string, resource: string) =>
  statement.actions.some((pattern) => coversAction(pattern, action)) &&
  statement.resources.some((pattern) => covers(pattern, resource))

/**
 * The most characters a managed policy may hold, whitespace not counted:
 * https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_iam-quotas.html
 */
export const MANAGED_POLICY_LIMIT = 6144
