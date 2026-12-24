import { vi } from 'vitest'
import { answerRejections, constructPartialAPIGwEvent } from '../test-utils/helpers'
import { loggedLines } from '../test-utils/logs'

const setEventBody = (event: { body: string | null }, body: unknown) => {
  event.body = JSON.stringify(body)
}

const mockPublishAdminDataInvalidation = vi.fn()
vi.doMock('../lib/ws/actions', () => ({
  publishAdminDataInvalidation: mockPublishAdminDataInvalidation,
}))

const mockLambda = vi.fn((_name, fn) => answerRejections(fn, mockResponse))
const mockResponse = vi.fn()
const mockAuthorize = vi.fn()
const mockGetFrontendOrigin = vi.fn()
const mockGetAndUpdateUserByEmail = vi.fn()
const mockSetUserRole = vi.fn()
const mockFindUserByEmail = vi.fn()

vi.doMock('../lib/lambda', async () => ({
  ...(await vi.importActual<typeof import('../lib/lambda')>('../lib/lambda')),
  lambda: mockLambda,
  response: mockResponse,
}))

vi.doMock('../lib/auth', () => ({
  authorize: mockAuthorize,
  getAndUpdateUserByEmail: mockGetAndUpdateUserByEmail,
}))

vi.doMock('../lib/api-gw', () => ({
  getFrontendOrigin: mockGetFrontendOrigin,
}))

vi.doMock('../lib/user', () => ({
  findUserByEmail: mockFindUserByEmail,
  setUserRole: mockSetUserRole,
}))

const { default: putUserLambda } = await import('./handler')

describe('putUserLambda', () => {
  let warnSpy = vi.spyOn(console, 'warn')

  const event = constructPartialAPIGwEvent({
    body: JSON.stringify({
      email: 'test@example.com',
      name: 'Test User',
      roles: {
        org123: 'secretary',
        org456: 'admin',
      },
    }),
    headers: {},
  })

  beforeEach(() => {
    vi.clearAllMocks()

    // Spy on console methods to prevent logs from being displayed
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // Default mock implementations
    mockAuthorize.mockResolvedValue({
      admin: true,
      email: 'admin@example.com',
      id: 'user123',
      name: 'Admin User',
      roles: {},
    })

    mockGetFrontendOrigin.mockReturnValue('https://example.com')

    setEventBody(event, {
      email: 'test@example.com',
      name: 'Test User',
      roles: {
        org123: 'secretary',
        org456: 'admin',
      },
    })

    // Nobody has the address yet
    mockFindUserByEmail.mockResolvedValue(undefined)

    mockGetAndUpdateUserByEmail.mockResolvedValue({
      email: 'test@example.com',
      id: 'user456',
      name: 'Test User',
      roles: {},
    })

    mockSetUserRole.mockImplementation((user: any, orgId: string, role: string) => {
      const updatedUser = { ...user }
      if (role === 'none') {
        delete updatedUser.roles[orgId]
      } else {
        updatedUser.roles = { ...updatedUser.roles, [orgId]: role }
      }
      return Promise.resolve(updatedUser)
    })
  })

  it('returns 401 if not authorized', async () => {
    mockAuthorize.mockResolvedValueOnce(null)

    await putUserLambda(event)

    expect(mockAuthorize).toHaveBeenCalledWith(event)
    expect(mockResponse).toHaveBeenCalledWith(401, 'Unauthorized', event)
    expect(mockGetAndUpdateUserByEmail).not.toHaveBeenCalled()
  })

  it('returns 403 if user is not an admin and has no admin roles', async () => {
    mockAuthorize.mockResolvedValueOnce({
      admin: false,
      id: 'user123',
      name: 'Regular User',
      roles: {
        org123: 'secretary', // Not an admin role
      },
    })

    await putUserLambda(event)

    expect(mockAuthorize).toHaveBeenCalledWith(event)
    expect(mockResponse).toHaveBeenCalledWith(403, 'Forbidden', event)
    expect(mockGetAndUpdateUserByEmail).not.toHaveBeenCalled()
  })

  it('allows users with admin role for an organization', async () => {
    mockAuthorize.mockResolvedValueOnce({
      admin: false,
      id: 'user123',
      name: 'Org Admin',
      roles: {
        org123: 'admin', // Admin for this org
      },
    })
    setEventBody(event, {
      email: 'test@example.com',
      name: 'Test User',
      roles: {
        org123: 'secretary',
      },
    })

    await putUserLambda(event)

    expect(mockAuthorize).toHaveBeenCalledWith(event)
    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })
    expect(mockResponse).not.toHaveBeenCalledWith(403, 'Forbidden', event)
  })

  it('returns 403 if an organization admin tries to set a role for another organization', async () => {
    mockAuthorize.mockResolvedValueOnce({
      admin: false,
      id: 'user123',
      name: 'Org Admin',
      roles: {
        org123: 'admin',
      },
    })

    setEventBody(event, {
      email: 'test@example.com',
      name: 'Test User',
      roles: {
        org456: 'admin',
      },
    })

    await putUserLambda(event)

    expect(mockGetAndUpdateUserByEmail).not.toHaveBeenCalled()
    expect(mockSetUserRole).not.toHaveBeenCalled()
    expect(loggedLines(warnSpy)).toContainEqual(
      expect.objectContaining({ message: 'user does not have right to set role', orgId: 'org456' })
    )
    expect(mockResponse).toHaveBeenCalledWith(403, 'Forbidden', event)
  })

  it('updates user name and roles successfully', async () => {
    await putUserLambda(event)

    // Verify user was retrieved and updated
    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })

    // Verify roles were set
    expect(mockSetUserRole).toHaveBeenCalledTimes(2)
    expect(mockSetUserRole).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'test@example.com',
        id: 'user456',
        name: 'Test User',
      }),
      'org123',
      'secretary',
      'Admin User',
      'https://example.com'
    )
    expect(mockSetUserRole).toHaveBeenCalledWith(
      expect.any(Object),
      'org456',
      'admin',
      'Admin User',
      'https://example.com'
    )

    // Verify response was returned
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('handles empty roles object', async () => {
    setEventBody(event, {
      email: 'test@example.com',
      name: 'Test User',
      roles: {},
    })

    await putUserLambda(event)

    // Verify user was retrieved and updated
    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })

    // Verify no roles were set
    expect(mockSetUserRole).not.toHaveBeenCalled()

    // Verify response was returned
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('handles undefined roles', async () => {
    setEventBody(event, {
      email: 'test@example.com',
      name: 'Test User',
      // No roles property
    })

    await putUserLambda(event)

    // Verify user was retrieved and updated
    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })

    // Verify no roles were set
    expect(mockSetUserRole).not.toHaveBeenCalled()

    // Verify response was returned
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('throws an error if getAndUpdateUserByEmail fails', async () => {
    const error = new Error('User not found')
    mockGetAndUpdateUserByEmail.mockRejectedValueOnce(error)

    await expect(putUserLambda(event)).rejects.toThrow('User not found')

    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })
    expect(mockSetUserRole).not.toHaveBeenCalled()
  })

  it('throws an error if setUserRole fails', async () => {
    const error = new Error('Role update failed')
    mockSetUserRole.mockRejectedValueOnce(error)

    await expect(putUserLambda(event)).rejects.toThrow('Role update failed')

    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })
    expect(mockSetUserRole).toHaveBeenCalledTimes(1)
  })

  const expectNothingWritten = () => {
    expect(mockGetAndUpdateUserByEmail).not.toHaveBeenCalled()
    expect(mockSetUserRole).not.toHaveBeenCalled()
    expect(mockPublishAdminDataInvalidation).not.toHaveBeenCalled()
  }

  it.each([['superuser'], [''], [1], [true], [{ admin: true }], [['admin']]])(
    'returns 400 and writes nothing when one of the roles is %j',
    async (role) => {
      setEventBody(event, { email: 'test@example.com', name: 'Test User', roles: { org123: 'admin', org456: role } })

      await putUserLambda(event)

      const message = 'must be one of: admin, secretary, none'
      expect(mockResponse).toHaveBeenCalledWith(
        400,
        { errors: [{ field: 'roles.org456', message }], message: `Bad request: roles.org456 ${message}` },
        event
      )
      expect(mockFindUserByEmail).not.toHaveBeenCalled()
      expectNothingWritten()
    }
  )

  it('returns 400 when the email is missing', async () => {
    setEventBody(event, { name: 'Test User', roles: { org123: 'admin' } })

    await putUserLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(
      400,
      expect.objectContaining({ message: 'Bad request: email is required' }),
      event
    )
    expectNothingWritten()
  })

  it('returns 400 when the body is not an object', async () => {
    setEventBody(event, null)

    await putUserLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(
      400,
      expect.objectContaining({ message: 'Bad request: must be an object' }),
      event
    )
    expectNothingWritten()
  })

  it('answers 403 rather than 400 for an unknown role in an organization the caller does not administer', async () => {
    mockAuthorize.mockResolvedValueOnce({
      admin: false,
      email: 'admin@example.com',
      id: 'user123',
      name: 'Org Admin',
      roles: { org123: 'admin' },
    })
    setEventBody(event, { email: 'test@example.com', name: 'Test User', roles: { org456: 'superuser' } })

    await putUserLambda(event)

    expect(mockResponse).toHaveBeenCalledWith(403, 'Forbidden', event)
    expectNothingWritten()
  })

  it.each([['none'], [null]])('removes the role when it is %j', async (role) => {
    setEventBody(event, { email: 'test@example.com', name: 'Test User', roles: { org123: role } })

    await putUserLambda(event)

    expect(mockSetUserRole).toHaveBeenCalledTimes(1)
    expect(mockSetUserRole).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'user456' }),
      'org123',
      'none',
      'Admin User',
      'https://example.com'
    )
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })

  it('accepts a whole user and ignores what it does not set', async () => {
    setEventBody(event, {
      admin: true,
      email: 'test@example.com',
      id: '',
      judge: ['NOU'],
      name: 'Test User',
      phone: '+358401234567',
      roles: { org123: 'secretary' },
    })

    await putUserLambda(event)

    expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('test@example.com', { name: 'Test User' })
    expect(mockResponse).toHaveBeenCalledWith(200, expect.not.objectContaining({ admin: true }), event)
  })

  describe("the caller's own user", () => {
    const clubAdmin = {
      admin: false,
      email: 'Admin@example.com',
      id: 'user123',
      name: 'Org Admin',
      roles: { org123: 'admin' },
    }
    const globalAdmin = { ...clubAdmin, admin: true, roles: {} }

    it.each([
      ['a club admin', clubAdmin, 'admin@example.com', 'secretary'],
      ['a club admin removing the role', clubAdmin, 'admin@example.com', null],
      ['a global admin', globalAdmin, 'admin@example.com', 'secretary'],
      ['an address in another case', clubAdmin, 'ADMIN@Example.COM', 'none'],
      ['an address with surrounding space', clubAdmin, '  admin@example.com ', 'none'],
    ])('returns 403 and writes nothing for %s', async (_case, caller, email, role) => {
      mockAuthorize.mockResolvedValueOnce(caller)
      setEventBody(event, { email, id: 'another', name: 'New Name', roles: { org123: role } })

      await putUserLambda(event)

      expect(mockResponse).toHaveBeenCalledWith(403, 'Forbidden', event)
      expect(loggedLines(warnSpy)).toContainEqual(
        expect.objectContaining({ message: 'trying to set own roles', userId: 'user123' })
      )
      expectNothingWritten()
    })

    it("returns 403 and writes nothing when the address finds the caller's own row", async () => {
      mockAuthorize.mockResolvedValueOnce(clubAdmin)
      mockFindUserByEmail.mockResolvedValueOnce({ ...clubAdmin, email: 'old@example.com' })
      setEventBody(event, { email: 'old@example.com', name: 'New Name', roles: { org123: 'none' } })

      await putUserLambda(event)

      expect(mockFindUserByEmail).toHaveBeenCalledWith('old@example.com')
      expect(mockResponse).toHaveBeenCalledWith(403, 'Forbidden', event)
      expectNothingWritten()
    })

    it.each([[undefined], [null], [{}]])('is still accepted when the roles are %j', async (roles) => {
      mockAuthorize.mockResolvedValueOnce(clubAdmin)
      setEventBody(event, { email: 'admin@example.com', name: 'New Name', roles })

      await putUserLambda(event)

      expect(mockGetAndUpdateUserByEmail).toHaveBeenCalledWith('admin@example.com', { name: 'New Name' })
      expect(mockSetUserRole).not.toHaveBeenCalled()
      expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
    })
  })

  it('sets the roles of another user the address finds', async () => {
    mockFindUserByEmail.mockResolvedValueOnce({ email: 'test@example.com', id: 'user456', name: 'Test User' })

    await putUserLambda(event)

    expect(mockSetUserRole).toHaveBeenCalledTimes(2)
    expect(mockResponse).toHaveBeenCalledWith(200, expect.any(Object), event)
  })
})
