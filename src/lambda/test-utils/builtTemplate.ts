import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

/** Builds the SAM template from template/ as a deploy does, and reads it. */
export const buildTemplate = () => {
  execFileSync(process.execPath, ['scripts/build-template.mjs'], { stdio: 'ignore' })

  return readFileSync('dist/template.yaml', 'utf8')
}
