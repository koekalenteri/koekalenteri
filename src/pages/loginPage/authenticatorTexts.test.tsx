import { screen } from '@testing-library/react'
import { CODE_DESTINATION, openRoute, setUpAuthenticator, user } from '../../test-utils/authenticator'

/** Texts Amplify assembles as it draws, which a vocabulary entry alone cannot show are right. */
describe('the Authenticator in Finnish', () => {
  setUpAuthenticator()

  it('tells where the sign-up code went, in one Finnish message', async () => {
    await openRoute('confirmSignUp')

    expect(
      screen.getByText(
        `Koodi on matkalla. Kirjaudu sisään syöttämällä koodi, jonka lähetimme osoitteeseen ${CODE_DESTINATION}. Sen saapumisessa voi kestää hetki.`
      )
    ).toBeInTheDocument()
  })

  // The message of Cognito's NotAuthorizedException, which the login shows through its vocabulary.
  it('tells in Finnish that the sign-in failed', async () => {
    await openRoute('signIn', undefined, {
      handleSignIn: () => Promise.reject(new Error('Incorrect username or password.')),
    })

    await user.type(screen.getByLabelText('Sähköposti'), 'h@e.fi')
    await user.type(screen.getByLabelText('Salasana'), 'Salasana1')
    await user.click(screen.getByRole('button', { name: 'Kirjaudu' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Väärä sähköpostiosoite tai salasana.')
  })

  // The user pool's password policy, checked before Cognito refuses the password in English.
  it.each([
    ['Sala1', 'Salasanassa on oltava vähintään 8 merkkiä'],
    ['SALASANA1', 'Salasanassa on oltava pieniä kirjaimia'],
    ['salasana1', 'Salasanassa on oltava isoja kirjaimia'],
    ['Salasanaa', 'Salasanassa on oltava numeroita'],
  ])('refuses the sign-up password %s: %s', async (password, message) => {
    await openRoute('signUp')

    await user.type(screen.getByLabelText('Sähköposti'), 'h@e.fi')
    await user.type(screen.getByLabelText('Salasana'), password)
    await user.tab()

    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })
})
