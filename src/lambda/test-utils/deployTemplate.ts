import { readFileSync } from 'node:fs'
import { parseTemplate, recordField, templateEvaluator } from './cloudFormation'

const template = parseTemplate(readFileSync('aws/github-deploy-role.yaml', 'utf8'))

/** The deploy role's template, aws/github-deploy-role.yaml, as deployed with the parameters. */
export const deployed = (parameters: Record<string, string> = {}) =>
  templateEvaluator(template, 'koekalenteri-github-deploy', parameters)

/** The policy document of one of its managed policies. */
export const deployedPolicy = (id: string, parameters: Record<string, string> = {}) => {
  const { evaluate, resources } = deployed(parameters)

  return evaluate(recordField(recordField(resources, id), 'Properties').PolicyDocument)
}
