import type { JsonEmailTemplate, Language } from '../../types'
import { mapWithConcurrency } from '../../lib/utils'
import { LANGUAGES } from '../../types'
import { putSesTemplates } from '../lib/emailTemplate'
import { LambdaError } from '../lib/lambda'
import { logger } from '../lib/log'
import {
  readEmailTemplate,
  readEmailTemplates,
  writeEmailTemplateAsRead,
} from '../lib/repositories/emailTemplateRepository'
import { publishAdminDataInvalidation } from '../lib/ws/actions'

/*
 * One-time step (KOE-1762): the deploy adds the team's row to the templates stored before the field
 * `teamName` existed. Once every environment has run it, delete this file, its test, its call in
 * handler.ts, `writeEmailTemplateAsRead` and `beforeTeamRow` in src/types/Email.ts, and the sentences
 * about it. Searching for KOE-1762 finds those in AGENTS.md, release.yml, seed-email-templates.yaml,
 * handler.ts and the README of emailTemplateDefaults (other hits are the field `teamName`, which
 * stays). Two do not name the issue: the README of repositories and the guide's admin/application.md.
 */

interface TemplateLanguage {
  id: string
  language: Language
}

/** Goes to the deploy's log, which is public: ids, languages and fixed reasons, never an error's own message. */
export interface TeamRowReport {
  added: TemplateLanguage[]
  /** What the next deploy tries again; without an id when the step itself failed. */
  failed: { id?: string; reason: string }[]
  /** Sources without exactly one dog row, left as they are and not looked at again. */
  noDogRow: TemplateLanguage[]
}

/** The start of the dog's table row: the tags before the label, the label with its padding, the separator. */
const DOG_ROW: Record<Language, RegExp> = {
  en: /^((?:\{\{[^{}]*\}\})*)(Dog[ \t]*)(:?\|)/,
  fi: /^((?:\{\{[^{}]*\}\})*)(Koira[ \t]*)(:?\|)/,
}
const TEAM_LABEL: Record<Language, string> = { en: 'Team', fi: 'Joukkue' }

/**
 * The source with the team's row before the dog's, or undefined without exactly one dog row. The
 * condition closes at the start of the dog's row: on a line of its own it would leave an empty row.
 */
const withTeamRow = (source: string, language: Language): string | undefined => {
  const isDogRow = (line: string) => line.includes('{{reg.dog.regNo}}') && DOG_ROW[language].test(line)
  const lines = source.split('\n')
  if (lines.filter(isDogRow).length !== 1) return undefined

  const addRow = (_start: string, tags: string, label: string, separator: string) => {
    const teamLabel = TEAM_LABEL[language].padEnd(label.length)
    return `${tags}{{#if teamName}}${teamLabel}${separator} {{teamName}}\n{{/if}}${label}${separator}`
  }
  return lines.map((line) => (isDogRow(line) ? line.replace(DOG_ROW[language], addRow) : line)).join('\n')
}

const addToTemplate = async (read: JsonEmailTemplate, report: TeamRowReport) => {
  const { id } = read
  const withRow: Partial<Record<Language, string>> = {}
  const beforeTeamRow: Partial<Record<Language, string>> = {}
  const added: TemplateLanguage[] = []
  const noDogRow: TemplateLanguage[] = []

  for (const language of LANGUAGES) {
    const source = read[language]
    if (source.includes('teamName')) continue
    const changed = withTeamRow(source, language)
    if (changed === undefined) {
      noDogRow.push({ id, language })
    } else {
      withRow[language] = changed
      beforeTeamRow[language] = source
      added.push({ id, language })
    }
  }

  const changes: Partial<JsonEmailTemplate> = { beforeTeamRow }
  if (added.length) {
    const now = new Date().toISOString()
    // SES first, as a save does: a failure there leaves the row unmarked, and the next deploy tries again.
    const ses = await putSesTemplates({ ...read, ...withRow })
    Object.assign(changes, withRow, { modifiedAt: now, modifiedBy: 'system', ses, updatedAt: now })
  }

  if (await writeEmailTemplateAsRead(read, changes)) {
    report.added.push(...added)
    report.noDogRow.push(...noDogRow)
    return
  }

  // An edit saved meanwhile wins, so SES gets its text back. A save that overlaps these seconds and
  // writes its row after ours is not noticed: SES can then keep our text until the next save.
  const edited = added.length ? await readEmailTemplate(id) : undefined
  if (edited) await putSesTemplates(edited)
  report.failed.push({ id, reason: 'edited meanwhile' })
}

/**
 * Adds the team's row to each stored template not marked with `beforeTeamRow`, and marks every
 * template it decided on, so a row someone removes later stays removed. Never throws: a failure is
 * reported and must not fail the deploy.
 */
export const addTeamRows = async (): Promise<TeamRowReport> => {
  const report: TeamRowReport = { added: [], failed: [], noDogRow: [] }
  try {
    const pending = ((await readEmailTemplates()) ?? []).filter((template) => !template.beforeTeamRow)
    // One at a time: SES limits the template calls.
    await mapWithConcurrency(pending, 1, async (template) => {
      try {
        await addToTemplate(template, report)
      } catch (error) {
        const reason = error instanceof LambdaError ? 'template refused' : 'SES or the table failed'
        report.failed.push({ id: template.id, reason })
      }
    })
    if (report.added.length) await publishAdminDataInvalidation(['emailTemplates'])
  } catch {
    report.failed.push({ reason: 'the step did not finish' })
  }

  if (report.failed.length || report.noDogRow.length) {
    logger.warn('team row not added to every email template', { failed: report.failed, noDogRow: report.noDogRow })
  }
  return report
}
