import type { Diagnostic, LintSource } from '@codemirror/lint'
import { EditorSelection } from '@uiw/react-codemirror'
import { findTemplateError } from '@/lib/emailTemplate'
import { elemOf, isObj, resolveForCompletion, resolveScopeBaseForPath } from './TemplateEditor.utils'

const HELPERS = new Set(['if', 'unless', 'each', 'else'])

const mustacheRe = /{{{?([^{}]*?)}}}?/g // naive but effective for linting
const blockParamsRe = /\bas\s+\|[^|]*\|/g
const identPathRe = /\b[A-Za-z_@][\w$]*(?:\.[A-Za-z_][\w$]*)*\b/g

type PathValidation = { ok: true } | { ok: false; badIdx: number }

function validatePath(base: any, parts: string[], start: number): PathValidation {
  let cur: any = base
  for (let j = start; j < parts.length; j++) {
    const seg = parts[j]
    if (seg === 'this' || seg === '..') continue
    if (!isObj(cur) || !(seg in cur)) return { badIdx: j, ok: false }
    cur = cur[seg]
    const el = elemOf(cur)
    if (el !== undefined) cur = el
  }
  return { ok: true }
}

function computeSegmentRange(innerStart: number, idmIndex: number, parts: string[], badIdx: number) {
  const before = parts.slice(0, badIdx).join('.')
  const segOffset = before ? before.length + 1 : 0
  const segStart = innerStart + idmIndex + segOffset
  const segEnd = segStart + parts[badIdx].length
  return { segEnd, segStart }
}

function getSuggestKeys(base: any, parts: string[], start: number, upToExclusive: number): string[] {
  let p: any = base
  for (let k = start; k < upToExclusive; k++) {
    const s = parts[k]
    if (s === 'this' || s === '..') continue
    const next = p?.[s]
    p = Array.isArray(next) ? (elemOf(next) ?? next) : next
  }
  return isObj(p) ? Object.keys(p) : []
}

/** The offset of a 1-based line's first character; the document's end for a line past the last. */
const lineStart = (doc: string, line: number): number => {
  let pos = 0
  for (let i = 1; i < line; i++) {
    const newline = doc.indexOf('\n', pos)
    if (newline < 0) return doc.length
    pos = newline + 1
  }
  return pos
}

/**
 * What would stop a save, as an error shown as you type, ahead of the field warnings: where
 * Handlebars stops on the document, or what a template may not use (KOE-1628). It marks the exact
 * span when there is one, and otherwise the whole line, since the parser knows the line but not the
 * column (KOE-1434).
 */
const saveBlockingDiagnostic = (doc: string): Diagnostic | undefined => {
  const error = findTemplateError(doc)
  if (!error) return undefined

  const start = lineStart(doc, error.line)
  const lineEnd = doc.indexOf('\n', start)
  const end = lineEnd < 0 ? doc.length : lineEnd
  const from = error.column === undefined ? start : Math.min(start + error.column, end)
  const to = error.endColumn === undefined ? end : Math.min(start + error.endColumn, end)

  return { from, message: error.message, severity: 'error', to: Math.max(from, to) }
}

export const getLintSource =
  (schema: object): LintSource =>
  (view) => {
    const diagnostics: Diagnostic[] = []
    const doc = view.state.doc.toString()

    const blocking = saveBlockingDiagnostic(doc)
    if (blocking) diagnostics.push(blocking)

    for (const m of doc.matchAll(mustacheRe)) {
      const inner = m[1]
      const innerStart = m.index + (m[0].startsWith('{{{') ? 3 : 2)
      const stripped = inner
        .replaceAll(/"(?:\\.|[^"]*)"|'(?:\\.|[^']*)'/g, (s) => ' '.repeat(s.length))
        // Block params (`as |item index|`) declare names, they do not read fields.
        .replaceAll(blockParamsRe, (s) => ' '.repeat(s.length))

      for (const idm of stripped.matchAll(identPathRe)) {
        const full = idm[0]
        if (HELPERS.has(full) || full.startsWith('@')) continue

        const pos = innerStart + idm.index
        const { parent } = resolveForCompletion(doc, pos, schema, full)
        if (!parent || !isObj(parent)) continue

        const { base, parts, start } = resolveScopeBaseForPath(doc, pos, schema, full)

        const validation = validatePath(base, parts, start)
        if (validation.ok) continue

        const badIdx = validation.badIdx
        const { segStart, segEnd } = computeSegmentRange(innerStart, idm.index, parts, badIdx)
        const suggestFrom = getSuggestKeys(base, parts, start, badIdx)

        diagnostics.push({
          actions: suggestFrom.slice(0, 3).map((k) => ({
            apply(v) {
              v.dispatch({
                changes: { from: segStart, insert: k, to: segEnd },
                selection: EditorSelection.cursor(segStart + k.length),
                userEvent: 'input.replace',
              })
            },
            name: `Replace with "${k}"`,
          })),
          from: segStart,
          message: `Unknown "${parts[badIdx]}" here.`,
          severity: 'warning',
          to: segEnd,
        })
      }
    }
    return diagnostics
  }
