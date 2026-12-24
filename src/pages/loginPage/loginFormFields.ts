import { passwordFormFields } from './passwordFormFields'

/** The Authenticator's `formFields`: the password fields, and the reset form's code field. */
export const loginFormFields = () => {
  const fields = passwordFormFields()

  return {
    ...fields,
    confirmResetPassword: {
      // Amplify's own label, 'Code *', reads in Finnish that a code was sent, which this form does not
      // know. The contact verification form shares that label and keeps it: a code was sent there.
      confirmation_code: { isRequired: true, label: 'Code', placeholder: 'Code' },
      ...fields.confirmResetPassword,
    },
  }
}
