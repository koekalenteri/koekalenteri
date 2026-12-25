import { ThemeProvider } from '@mui/material'
import { screen } from '@testing-library/react'
import { Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { TestProvider as Provider } from 'test-utils/AtomProvider'
import { eventWithEntryClosed } from '../../__mockData__/events'
import { MOCK_NO_ROLE_USER } from '../../api/__mocks__/user'
import { getStartListPreview } from '../../api/registration'
import { getUser } from '../../api/user'
import theme from '../../assets/Theme'
import { flushPromises, renderSuspended, TEST_ID_TOKEN } from '../../test-utils/utils'
import { idTokenAtom } from '../state'
import StartListPreviewPage from './StartListPreviewPage'

vi.mock('../../api/event')
vi.mock('../../api/organizer')
vi.mock('../../api/registration')
vi.mock('../../api/user')

const renderPreview = async (eventId: string) => {
  await renderSuspended(
    <ThemeProvider theme={theme}>
      <Provider initializeState={({ set }) => set(idTokenAtom, TEST_ID_TOKEN)}>
        <Suspense fallback={<div>loading...</div>}>
          <MemoryRouter initialEntries={[`/${eventId}`]}>
            <Routes>
              <Route path=":id" element={<StartListPreviewPage />} />
              <Route path="/login" element={<>Login</>} />
            </Routes>
          </MemoryRouter>
        </Suspense>
      </Provider>
    </ThemeProvider>
  )
  await flushPromises()
}

describe('StartListPreviewPage', () => {
  beforeAll(() => vi.useFakeTimers())
  afterEach(() => vi.runOnlyPendingTimers())
  afterAll(() => vi.useRealTimers())

  // A signed-in user without a role was sent to /login, which only sent them back (KOE-1734).
  it('tells a signed-in user without a role that they have no rights', async () => {
    vi.mocked(getUser).mockResolvedValueOnce(MOCK_NO_ROLE_USER)

    await renderPreview('testInvited')

    expect(screen.queryByText('Login')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'error.noAdminAccess' })).toBeInTheDocument()
    expect(getStartListPreview).not.toHaveBeenCalled()
  })

  // The public list reads its notes from the rows; the preview has the rows before they are published,
  // with provisional numbers, so it asks the event (KOE-1520).
  it('shows the rows of an unpublished class with the note that its list is not published', async () => {
    const { classes, id, startDate } = eventWithEntryClosed
    vi.mocked(getStartListPreview).mockResolvedValueOnce([
      {
        breeder: 'Kasvattaja',
        class: classes[0].class,
        dog: { name: 'Aapo', regNo: 'REG1' },
        group: { date: classes[0].date ?? startDate, key: 'ap', number: 1 },
        handler: 'Ohjaaja',
        numberProvisional: true,
        owner: 'Omistaja',
      },
    ])

    await renderPreview(id)

    expect(screen.getByText(/Aapo/)).toBeInTheDocument()
    expect(screen.getAllByText(/startListNotPublished/)).toHaveLength(classes.length)
  })
})
