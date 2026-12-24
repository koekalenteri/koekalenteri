import type { EmailTemplate, EmailTemplateContent, EmailTemplateError, TemplateError } from '../types'
import Handlebars from 'handlebars/dist/cjs/handlebars.js'
import { LANGUAGES } from '../types'

/**
 * A mismatched block ("if doesn't match each - 3:7") carries its position on the exception; the
 * parser only says it in the message, and the position is repeated there.
 */
interface LocatedException {
  lineNumber?: unknown
  column?: unknown
  endColumn?: unknown
  message?: unknown
}

const parseErrorRe = /^Parse error on line (\d+):\n[\s\S]*\n(Expecting .*)$/
const positionSuffixRe = / - \d+:\d+$/

/**
 * The parser names the token it choked on by its grammar name. The ones a template author actually
 * runs into are said in words; anything else keeps the parser's own line.
 */
const explainParseError = (expecting: string): string => {
  if (expecting.endsWith("got 'EOF'")) return 'The template ends before a {{ }} or a block is closed'
  if (expecting.endsWith("got 'OPEN_ENDBLOCK'")) return 'A closing {{/…}} without a block to close'
  if (expecting.endsWith("got 'INVALID'")) return 'Unexpected character inside {{ }}'
  if (expecting.endsWith("got 'CLOSE_UNESCAPED'")) return 'Too many closing braces'
  return expecting
}

const isNumber = (value: unknown): value is number => typeof value === 'number'

const describe = (e: unknown): TemplateError => {
  const located: LocatedException = typeof e === 'object' && e !== null ? e : {}
  const message = typeof located.message === 'string' ? located.message : 'Invalid template'

  if (isNumber(located.lineNumber)) {
    return {
      column: isNumber(located.column) ? located.column : undefined,
      endColumn: isNumber(located.endColumn) ? located.endColumn : undefined,
      line: located.lineNumber,
      message: message.replace(positionSuffixRe, ''),
    }
  }

  const parsed = parseErrorRe.exec(message)
  if (parsed) return { line: Number(parsed[1]), message: explainParseError(parsed[2]) }

  return { line: 1, message }
}

/** The blocks a template may use. */
const BLOCKS: ReadonlySet<string> = new Set(['if', 'unless', 'each'])

/** The fields that may be written unescaped, `{{{link}}}`: the links the server builds itself (KOE-1628). */
const UNESCAPED_FIELDS: ReadonlySet<string> = new Set(['link', 'paymentLink', 'invitationLink'])

type NamedNode = hbs.AST.PathExpression | hbs.AST.Literal | hbs.AST.SubExpression

/** The name as the author wrote it, or an ellipsis for what has none, such as a number. */
const nameOf = (node: NamedNode): string =>
  'original' in node && typeof node.original === 'string' ? node.original : '…'

/**
 * Walks a parsed template and keeps the first thing in it that a template may not use: a field
 * written unescaped that is not one of the server's links, an unknown block, a raw block, a partial
 * or a decorator.
 */
class ContentCheck extends Handlebars.Visitor {
  error: TemplateError | undefined
  /** False inside a list, or where block params are declared: there a name may mean something else. */
  private atRoot = true

  private refuse({ loc }: NamedNode, message: string) {
    this.error ??= { column: loc.start.column, endColumn: loc.end.column, line: loc.start.line, message }
  }

  private refusePartial(name: NamedNode) {
    this.refuse(name, `"${nameOf(name)}" is a partial or a decorator, which a template cannot use`)
  }

  private acceptProgram(program: hbs.AST.Program | undefined, sameScope: boolean) {
    if (!program) return
    const outer = this.atRoot
    this.atRoot = outer && sameScope && !program.blockParams?.length
    this.accept(program)
    this.atRoot = outer
  }

  MustacheStatement({ escaped, hash, params, path }: hbs.AST.MustacheStatement) {
    if (escaped) return
    const plain = this.atRoot && 'parts' in path && !path.data && path.depth === 0 && !params.length && !hash
    if (plain && UNESCAPED_FIELDS.has(path.parts.join('.'))) return
    const allowed = [...UNESCAPED_FIELDS].join(', ')
    this.refuse(path, `Write {{${nameOf(path)}}}: only ${allowed} can be unescaped, and not inside #each`)
  }

  BlockStatement({ inverse, openStrip, path, program }: hbs.AST.BlockStatement) {
    // The parser leaves the content of a raw block, {{{{if x}}}}, unparsed, and gives it no strip flags.
    if (typeof openStrip.open !== 'boolean') {
      this.refuse(path, `"${path.original}" is a raw block, which a template cannot use: write {{#${path.original}}}`)
    }
    if (!BLOCKS.has(path.original)) {
      this.refuse(path, `Unknown block "${path.original}": the blocks are ${[...BLOCKS].join(', ')}`)
    }
    this.acceptProgram(program, path.original !== 'each')
    this.acceptProgram(inverse, true)
  }

  PartialStatement({ name }: hbs.AST.PartialStatement) {
    this.refusePartial(name)
  }

  PartialBlockStatement({ name }: hbs.AST.PartialBlockStatement) {
    this.refusePartial(name)
  }

  Decorator({ path }: hbs.AST.Decorator) {
    this.refusePartial(path)
  }

  DecoratorBlock({ path }: hbs.AST.DecoratorBlock) {
    this.refusePartial(path)
  }
}

/**
 * Where Handlebars stops on a template's source, or the first thing in it a template may not use
 * (`ContentCheck`); nothing when it is fine. This is the check the editor runs as you type and the
 * server runs before it touches SES, because SES itself only ever says "Handlebars compilation
 * failed for input Template Content" (KOE-1434).
 */
export const findTemplateError = (source: string): TemplateError | undefined => {
  try {
    const check = new ContentCheck()
    check.accept(Handlebars.parse(source))
    return check.error
  } catch (e) {
    return describe(e)
  }
}

/** The error of the first language whose source has one, Finnish before English, or nothing. */
export const findEmailTemplateError = (template: Pick<EmailTemplate, 'fi' | 'en'>): EmailTemplateError | undefined => {
  for (const language of LANGUAGES) {
    const error = findTemplateError(template[language])
    if (error) return { ...error, language }
  }
  return undefined
}

/** The parts SES stores, those the template has. */
const partsOf = ({ HtmlPart, SubjectPart, TextPart }: EmailTemplateContent): string[] =>
  [SubjectPart, TextPart, HtmlPart].filter((part) => part !== undefined)

/**
 * Why the parts generated from a source cannot be used, or nothing. The Markdown conversion resolves
 * escapes and entities, so the parts are held to the same check as the source (KOE-1628). Their
 * lines are not the source's, so only the reason is told.
 */
export const findGeneratedTemplateError = (template: EmailTemplateContent): string | undefined => {
  for (const part of partsOf(template)) {
    const error = findTemplateError(part)
    if (error) return error.message
  }
  return undefined
}

/**
 * The name of a template in SES: each stack keeps its own copy of every template in every language
 * (`registration-koekalenteri-dev-fi`). Saving and sending both name it this way, and the stack's SES
 * grant is checked against it (template/policies/send-email-policy.yaml, KOE-1617).
 */
export const sesTemplateName = (id: string, stackName: string, language: string): string =>
  `${id}-${stackName}-${language}`

/**
 * What compiling and rendering the SES parts on empty data has to say, when SES has rejected a
 * template whose source parses: "#if requires exactly one argument" or 'Missing helper: "foo"',
 * where SES said nothing. Nothing when every part renders; the rejection is then SES's to explain.
 */
export const explainTemplateRejection = (template: EmailTemplateContent): string | undefined => {
  for (const part of partsOf(template)) {
    try {
      Handlebars.compile(part)({})
    } catch (e) {
      return e instanceof Error ? e.message : 'Invalid template'
    }
  }
  return undefined
}
