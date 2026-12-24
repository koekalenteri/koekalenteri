import { render, screen } from '@testing-library/react'
import { describeWithTranslations } from '@/test-utils/language'
import { TemplateErrorAlert } from './TemplateErrorAlert'

vi.mock('react-i18next', async (importOriginal) =>
  (await import('@/test-utils/language')).spyOnUseTranslation(importOriginal)
)

describe('TemplateErrorAlert', () => {
  it.each([
    [
      'a syntax error with its column',
      { column: 4, language: 'fi' as const, line: 3, message: "if doesn't match each" },
      'templateEditor.errorAtColumn',
    ],
    [
      'a syntax error the parser only knows the line of',
      { language: 'en' as const, line: 7, message: 'Too many closing braces' },
      'templateEditor.errorOnLine',
    ],
    [
      'a rejection with no line',
      { language: 'fi' as const, message: '#if requires exactly one argument' },
      'templateEditor.rejected',
    ],
    ['a failure with no language', { message: 'missing token' }, 'templateEditor.saveFailed'],
  ])('says %s', (_name, error, key) => {
    render(<TemplateErrorAlert error={error} />)

    expect(screen.getByRole('alert')).toHaveTextContent(key)
  })

  describeWithTranslations('en', () => {
    it('shows the braces of a reason as they are written (KOE-1628)', () => {
      render(<TemplateErrorAlert error={{ language: 'en', message: 'Write {{reg.notes}} and {{message}}' }} />)

      expect(screen.getByRole('alert')).toHaveTextContent(
        'Error in the English template: Write {{reg.notes}} and {{message}}'
      )
    })
  })
})
