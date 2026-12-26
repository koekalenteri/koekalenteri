import { vi } from 'vitest'
import { constructPartialAPIGwEvent } from '../test-utils/helpers'
import { httpError } from './lambda'

const mockAuthorizeWithMemberOf = vi.fn()

vi.doMock('./auth', () => ({ authorizeWithMemberOf: mockAuthorizeWithMemberOf }))

const { authorizeOrganizer } = await import('./organizerAuth')

describe('authorizeOrganizer', () => {
  const request = constructPartialAPIGwEvent({})
  const member = { memberOf: ['club-1'], user: { id: 'user-1' } }

  beforeEach(() => {
    mockAuthorizeWithMemberOf.mockReset().mockResolvedValue(member)
  })

  it('answers the club to a member of it', async () => {
    await expect(authorizeOrganizer(request, 'club-1')).resolves.toBe('club-1')
  })

  it('answers any club to an admin', async () => {
    mockAuthorizeWithMemberOf.mockResolvedValue({ memberOf: [], user: { admin: true, id: 'admin-1' } })

    await expect(authorizeOrganizer(request, 'club-1')).resolves.toBe('club-1')
  })

  it.each([
    ['another club', 'club-2', 403],
    ['no club', undefined, 400],
    ['an empty club', '', 400],
  ])('refuses %s', async (_name, organizerId, status) => {
    await expect(authorizeOrganizer(request, organizerId)).rejects.toMatchObject({ status })
  })

  it('refuses whom the authorization refuses, whatever the club', async () => {
    mockAuthorizeWithMemberOf.mockRejectedValue(httpError(401, 'Unauthorized'))

    await expect(authorizeOrganizer(request, undefined)).rejects.toMatchObject({ status: 401 })
  })
})
