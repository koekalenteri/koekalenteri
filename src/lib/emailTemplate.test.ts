import {
  explainTemplateRejection,
  findEmailTemplateError,
  findGeneratedTemplateError,
  findTemplateError,
  sesTemplateName,
} from './emailTemplate'

describe('emailTemplate', () => {
  describe('sesTemplateName', () => {
    it("names the stack's copy of a template in one language", () => {
      expect(sesTemplateName('registration', 'koekalenteri-dev', 'fi')).toBe('registration-koekalenteri-dev-fi')
    })
  })

  describe('findTemplateError', () => {
    it.each([
      ['plain text', 'Hei!'],
      ['a mustache', 'Hei {{reg.dog.name}}'],
      ['nested blocks', '{{#each qualifyingResults}}{{#if this.type}}{{this.type}}{{/if}}{{/each}}'],
      ['an empty source', ''],
    ])('accepts %s', (_name, source) => {
      expect(findTemplateError(source)).toBeUndefined()
    })

    it('names the block that is closed with the wrong tag, with its position', () => {
      expect(findTemplateError('Hei\n\nx {{#if reg.dog}}\nrivi\n{{/each}}')).toEqual({
        column: 5,
        endColumn: 7,
        line: 3,
        message: "if doesn't match each",
      })
    })

    it('names the line a mustache is left open on', () => {
      expect(findTemplateError('Hei\n{{reg.dog\nterve')).toEqual({
        line: 2,
        message: 'Unexpected character inside {{ }}',
      })
    })

    it('names the last line when a block is never closed', () => {
      expect(findTemplateError('x\n\n{{#if reg.notes}}\nfoo')).toEqual({
        line: 4,
        message: 'The template ends before a {{ }} or a block is closed',
      })
    })

    it('names a closing tag with nothing to close', () => {
      expect(findTemplateError('foo\n{{/if}}')).toEqual({
        line: 2,
        message: 'A closing {{/…}} without a block to close',
      })
    })

    it('names one closing brace too many', () => {
      expect(findTemplateError('{{foo }}}')).toEqual({ line: 1, message: 'Too many closing braces' })
    })

    it('keeps the parser line for a token it has no words for', () => {
      expect(findTemplateError('{{#if}}\n{{else}}\n{{else}}\n{{/if}}')).toEqual({
        line: 3,
        message: "Expecting 'OPEN_ENDBLOCK', got 'INVERSE'",
      })
    })
  })

  describe('findEmailTemplateError', () => {
    it('is nothing when both languages parse', () => {
      expect(findEmailTemplateError({ en: '{{title}}', fi: '{{title}}' })).toBeUndefined()
    })

    it('names the Finnish template first', () => {
      expect(findEmailTemplateError({ en: '{{/if}}', fi: 'a\n{{/if}}' })).toEqual({
        language: 'fi',
        line: 2,
        message: 'A closing {{/…}} without a block to close',
      })
    })

    it('names the English template when Finnish parses', () => {
      expect(findEmailTemplateError({ en: '{{/if}}', fi: 'ok' })).toEqual({
        language: 'en',
        line: 1,
        message: 'A closing {{/…}} without a block to close',
      })
    })
  })

  // Only a link the server builds itself may skip the escaping (KOE-1628).
  describe('findEmailTemplateError on what a template may use', () => {
    const errorIn = (fi: string) => findEmailTemplateError({ en: '', fi })

    it.each([
      ['a link', '{{{link}}}'],
      ['a payment link with a path after it', '[pay]({{{paymentLink}}}/now)'],
      ['an invitation link', '{{{invitationLink}}}'],
      ['a link inside if and unless', '{{#if reg.notes}}{{#unless reg.cancelled}}{{{link}}}{{/unless}}{{/if}}'],
      ['a link in the else of a list', '{{#each qualifyingResults}}{{this.type}}{{else}}{{{link}}}{{/each}}'],
      ['every known block', '{{^if text}}-{{/if}}{{#each reg.dates as |d|}}{{d.date}}{{/each}}'],
      ['an else if', '{{#if text}}-{{else if reg.notes}}{{reg.notes}}{{/if}}'],
      ['blocks that strip the space around them', '{{~#if text~}}-{{~/if~}}'],
      ['a lookup', '{{lookup reg "notes"}}'],
    ])('accepts %s', (_name, source) => {
      expect(errorIn(source)).toBeUndefined()
    })

    it.each([
      ['an entrant field', '{{{reg.notes}}}', 'reg.notes'],
      ['the additional message', '{{{text}}}', 'text'],
      ['an ampersand', '{{&reg.dog.name}}', 'reg.dog.name'],
      ['a field inside if', '{{#if reg.notes}}{{{reg.notes}}}{{/if}}', 'reg.notes'],
      ['a field in an else', '{{#if text}}-{{else}}{{{reg.notes}}}{{/if}}', 'reg.notes'],
      ['a field inside each', '{{#each qualifyingResults}}{{{this.judge}}}{{/each}}', 'this.judge'],
      ['a name a list item gives another meaning', '{{#each qualifyingResults}}{{{link}}}{{/each}}', 'link'],
      ['a link in a block inside a list', '{{#each a}}{{#if b}}{{{link}}}{{/if}}{{/each}}', 'link'],
      ['a data variable named after a link', '{{{@link}}}', '@link'],
      ['a link of the scope above', '{{{../link}}}', '../link'],
      ['the first of two fields', '{{{reg.a}}} {{{reg.b}}}', 'reg.a'],
      ['a name block params give another meaning', '{{#if reg as |link|}}{{{link}}}{{/if}}', 'link'],
      ['a link of another object', '{{{reg.link}}}', 'reg.link'],
      ['a field under a link', '{{{link.notes}}}', 'link.notes'],
      ['a helper', '{{{lookup reg "notes"}}}', 'lookup'],
      ['a link with a parameter', '{{{link reg.notes}}}', 'link'],
      ['a link with a named parameter', '{{{link to=reg.notes}}}', 'link'],
    ])('refuses %s unescaped, naming the field', (_name, source, field) => {
      expect(errorIn(source)).toEqual(
        expect.objectContaining({ language: 'fi', line: 1, message: expect.stringContaining(`{{${field}`) })
      )
    })

    it('places the field on its line and in its column', () => {
      expect(findEmailTemplateError({ en: 'Hi\n\nNotes: {{{reg.notes}}}', fi: 'Hei' })).toEqual(
        expect.objectContaining({ column: 10, endColumn: 19, language: 'en', line: 3 })
      )
    })

    it('refuses a raw block, whose content is not parsed, with its position', () => {
      expect(errorIn('Hei\n\nx {{{{if text}}}}{{reg.notes}}{{{{/if}}}}')).toEqual({
        column: 6,
        endColumn: 8,
        language: 'fi',
        line: 3,
        message: '"if" is a raw block, which a template cannot use: write {{#if}}',
      })
    })

    it.each([
      ['an unknown block', '{{#foo}}x{{/foo}}', 'foo'],
      ['a with block', '{{#with reg}}{{notes}}{{/with}}', 'with'],
      ['a block named after a field', '{{#link}}x{{/link}}', 'link'],
      ['an unknown block inside a known one', '{{#if text}}{{#foo}}x{{/foo}}{{/if}}', 'foo'],
      ['a partial', '{{> footer}}', 'footer'],
      ['a partial block', '{{#> footer}}x{{/footer}}', 'footer'],
      ['an inline partial', '{{#*inline "footer"}}x{{/inline}}', 'inline'],
      ['a decorator', '{{* footer}}', 'footer'],
    ])('refuses %s, naming it', (_name, source, name) => {
      expect(errorIn(source)).toEqual(
        expect.objectContaining({ language: 'fi', line: 1, message: expect.stringContaining(name) })
      )
    })
  })

  describe('findGeneratedTemplateError', () => {
    const parts = {
      HtmlPart: '<a href="{{{link}}}">x</a>',
      SubjectPart: '{{subject}}',
      TemplateName: 'x',
      TextPart: 'x',
    }

    it('is nothing when every part may be used', () => {
      expect(findGeneratedTemplateError(parts)).toBeUndefined()
      expect(findGeneratedTemplateError({ TemplateName: 'x' })).toBeUndefined()
    })

    it.each(['SubjectPart', 'TextPart', 'HtmlPart'])('gives the reason of a refused %s', (part) => {
      expect(findGeneratedTemplateError({ ...parts, [part]: 'x {{{reg.notes}}}' })).toContain('{{reg.notes}}')
      expect(findGeneratedTemplateError({ ...parts, [part]: 'x {{/if}}' })).toBe(
        'A closing {{/…}} without a block to close'
      )
    })
  })

  describe('explainTemplateRejection', () => {
    it('is nothing when every part renders', () => {
      expect(
        explainTemplateRejection({
          HtmlPart: '<p>{{#if reg.notes}}{{reg.notes}}{{/if}}</p>',
          SubjectPart: '{{subject}}',
          TemplateName: 'x',
          TextPart: '{{#each qualifyingResults}}{{this.type}}{{/each}}',
        })
      ).toBeUndefined()
    })

    it('says what the compiler says of a block helper without its argument', () => {
      expect(explainTemplateRejection({ HtmlPart: '{{#if}}x{{/if}}', TemplateName: 'x' })).toBe(
        '#if requires exactly one argument'
      )
    })

    it('names a helper that does not exist', () => {
      expect(explainTemplateRejection({ SubjectPart: '{{foo bar}}', TemplateName: 'x' })).toBe('Missing helper: "foo"')
    })
  })
})
