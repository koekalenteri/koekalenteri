import { I18n } from '@aws-amplify/core'
import { screen } from '@testing-library/react'
import { openRoute, setUpAuthenticator } from '../../test-utils/authenticator'
import { loginFormFields } from './loginFormFields'
import { passwordFormFields } from './passwordFormFields'

const codeField = (label: string) => {
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: label })
  return {
    autocomplete: input.getAttribute('autocomplete'),
    first: document.querySelector('input') === input,
    name: input.name,
    placeholder: input.placeholder,
    required: input.required,
    type: input.type,
  }
}

describe('loginFormFields', () => {
  setUpAuthenticator()

  it('labels the code field of the password reset form Koodi and keeps the field as Amplify draws it', async () => {
    const amplify = await openRoute('confirmResetPassword')
    const amplifyField = codeField('Sähköpostiisi lähetetty koodi')
    amplify.unmount()

    await openRoute('confirmResetPassword', loginFormFields())

    expect(codeField('Koodi')).toEqual(amplifyField)
  })

  it('labels it Code in English', () => {
    I18n.setLanguage('en')

    expect(loginFormFields().confirmResetPassword?.confirmation_code.label).toBe('Code')
  })

  it('adds nothing else to the password fields', () => {
    const { confirmResetPassword, ...others } = loginFormFields()
    const { confirmation_code: _, ...passwords } = confirmResetPassword ?? {}

    expect({ ...others, confirmResetPassword: passwords }).toEqual(passwordFormFields())
  })
})
