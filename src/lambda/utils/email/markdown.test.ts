import { readFileSync } from 'node:fs'
import Handlebars from 'handlebars/dist/cjs/handlebars.js'
import { findEmailTemplateError, findGeneratedTemplateError } from '../../../lib/emailTemplate'
import { markdownToHtml, markdownToTemplate, markdownToText } from './markdown'

const testTemplate =
  '[subject]: # ({{subject}}: {{reg.eventType}} {{eventDate}} {{event.location}})\n\n# {{title}}\n\n{{#unless reg.cancelled ~}}\n[Edit registration]({{link}}/edit)\n[Cancel registration]({{link}}/cancel)\n{{/unless}}\n\ntable header | is removed\n:-- | ----\nEvent          :| {{reg.eventType}} {{eventDate}} {{event.location}} {{#if event.name}}({{event.name}}){{/if}}\nClass          :| {{reg.class}}\nDog            :| {{reg.dog.regNo}} {{reg.dog.name}}\nIdentification :| {{reg.dog.rfid}}\nBreed          :| {{dogBreed}}\nOwne           :| {{reg.owner.name}}\nHometown       :| {{reg.owner.location}}\nEmail          :| {{reg.owner.email}}\nHandler        :| {{reg.handler.name}}\nHometown       :| {{reg.handler.location}}\nEmail          :| {{reg.handler.email}}\nPhone          :| {{reg.handler.phone}}\nTimes          :| {{regDates}}\nReserve        :| {{reserveText}}\n\n**Qualifying results**\n{{#each qualifyingResults}}\n{{this.type}} {{this.result}}, {{this.date}}, {{this.location}}, {{this.judge}}\n{{/each}}\n{{#if reg.notes}}\n\n**Notes**\n{{reg.notes}}\n{{/if}}\n\nYou can view your registration details here: [View registration details]({{link}})\n\nBest regards,\n{{#if event.contactInfo.secretary.name ~}}\n{{event.secretary.name}}\nSecretary\n{{/if ~}}\n{{#if event.contactInfo.secretary.email ~}}\n{{event.secretary.email}}\n{{/if ~}}\n{{#if event.contactInfo.secretary.phone ~}}\np. {{event.secretary.phone}}\n{{/if ~}}\n\n{{#if event.contactInfo.official.name ~}}\n{{event.official.name}}\nChief officer\n{{/if ~}}\n{{#if event.contactInfo.official.email ~}}\n{{event.official.email}}\n{{/if ~}}\n{{#if event.contactInfo.official.phone ~}}\np. {{event.official.phone}}\n{{/if ~}}'

const seeded: {
  'email-templates-table': { PutRequest: { Item: { en: { S: string }; fi: { S: string }; id: { S: string } } } }[]
} = JSON.parse(readFileSync('_test_data_/emailTemplates.json', 'utf8'))

/** The source of a template the local tables are seeded with. */
const seededSource = (id: string, language: 'en' | 'fi'): string =>
  seeded['email-templates-table'].find(({ PutRequest }) => PutRequest.Item.id.S === id)?.PutRequest.Item[language].S ??
  ''

describe('markdown', () => {
  describe('markdownToText', () => {
    it('should return empty string for empty imput', async () => {
      expect(await markdownToText('')).toEqual({ subject: '', text: '' })
    })

    it('should convert a template', async () => {
      expect(await markdownToText(testTemplate)).toMatchSnapshot()
    })
  })

  describe('markdownToHtml', () => {
    it('should return empty string for empty imput', async () => {
      expect(await markdownToHtml('')).toEqual('')
    })

    it('should convert a template', async () => {
      expect(await markdownToHtml(testTemplate)).toMatchSnapshot()
    })
  })

  describe('markdownToTemplate', () => {
    it('should return the template name', async () => {
      expect(await markdownToTemplate('testTemplateName', '')).toEqual({
        HtmlPart: '',
        SubjectPart: '',
        TemplateName: 'testTemplateName',
        TextPart: '',
      })
    })

    it('should return render detect [subject]', async () => {
      expect(await markdownToTemplate('testTemplateName', '[subject]: # (test)\n# content')).toEqual({
        HtmlPart: '<h1>content</h1>\n',
        SubjectPart: 'test',
        TemplateName: 'testTemplateName',
        TextPart: 'content\n\n',
      })
    })
  })

  // The block after the table is a paragraph of its own: right under the table it became a row, and
  // without a text the table was never closed.
  it.each(['en', 'fi'] as const)(
    'closes the table of the payment request with and without a text (%s)',
    async (language) => {
      const template = await markdownToTemplate('payment-request', seededSource('payment-request', language))
      const render = Handlebars.compile(template.HtmlPart)

      for (const text of ['', 'Lisäviesti']) {
        const [table, rest] = render({ text }).split('</table>')
        expect(table.match(/<tr>/g)).toHaveLength(4)
        expect(table.match(/<\/tr>/g)).toHaveLength(4)
        expect(rest.includes('Lisäviesti')).toBe(text !== '')
      }
    }
  )

  // KOE-1762: a row shown only when it has something to say opens its block in its own label and closes
  // it in the next row's label, so a template without a team keeps no trace of the row.
  describe('the team row of the registration template', () => {
    const render = async (source: string, teamName: string) => {
      const template = await markdownToTemplate('registration', source)
      expect(findGeneratedTemplateError(template)).toBeUndefined()
      const data = { reg: { class: 'ALO', dog: { name: 'REX', regNo: 'FI1/20' } }, teamName }
      const html = Handlebars.compile(template.HtmlPart)(data)
      const labels = [...html.matchAll(/<tr>\n<th[^>]*>([^<]*)<\/th>\n<td>[^<]*<\/td>\n<\/tr>/g)].map((m) =>
        m[1].trim()
      )
      expect(html.match(/<tr>/g)).toHaveLength(labels.length)
      const text = Handlebars.compile(template.TextPart)(data).split('\n')
      return { html, labels, text }
    }

    it.each([
      ['fi', seededSource('registration', 'fi'), ['Koe', 'Luokka', 'Joukkue', 'Koira'], /^Joukkue +: Golden Ring$/],
      ['en', seededSource('registration', 'en'), ['Event', 'Class', 'Team', 'Dog'], /^Team +: Golden Ring$/],
    ])('is there with a team and gone without one (%s)', async (_language, source, rows, line) => {
      expect(findEmailTemplateError({ en: source, fi: source })).toBeUndefined()

      const named = await render(source, 'Golden Ring')
      expect(named.labels.slice(0, 4)).toEqual(rows)
      expect(named.html).toContain('<td>Golden Ring</td>')
      expect(named.text).toContainEqual(expect.stringMatching(line))

      const unnamed = await render(source, '')
      expect(unnamed.labels).toEqual(named.labels.filter((label) => label !== rows[2]))
      expect(unnamed.text).toEqual(named.text.filter((row) => !line.test(row)))
    })
  })
})
