import type { DataRouter } from 'react-router'
import { createBrowserRouter } from 'react-router'
import { followRouter, reloadPage } from './navigation'

const pendingForever = () => new Promise<never>(() => undefined)

describe('reloadPage', () => {
  const assign = vi.fn()
  const reload = vi.fn()
  let router: DataRouter

  const start = (address: string) => {
    window.history.replaceState(null, '', address)
    router = createBrowserRouter([
      { element: null, path: '/' },
      { element: null, path: '/open' },
      { lazy: pendingForever, path: '*' },
    ])
    followRouter(router)
    vi.spyOn(globalThis, 'location', 'get').mockReturnValue({ ...globalThis.location, assign, reload })
  }

  /** A click on a link to a view whose file is still loading. */
  const click = async (to: string) => {
    void router.navigate(to)
    await vi.waitFor(() => expect(router.state.navigation.location).toBeDefined())
  }

  beforeEach(() => {
    assign.mockClear()
    reload.mockClear()
  })

  afterEach(() => {
    router.dispose()
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/')
  })

  it('opens the clicked view with its path, search and hash', async () => {
    start('/')
    await click('/r/event1/reg1?tab=list&name=a%20b#dogs')

    reloadPage()

    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(`${window.location.origin}/r/event1/reg1?tab=list&name=a%20b#dogs`)
    expect(reload).not.toHaveBeenCalled()
  })

  it('opens the clicked view when only its search differs', async () => {
    start('/direct?tab=list')
    await click('/direct?tab=dogs')

    reloadPage()

    expect(assign).toHaveBeenCalledWith(`${window.location.origin}/direct?tab=dogs`)
    expect(reload).not.toHaveBeenCalled()
  })

  it('opens the view clicked last', async () => {
    start('/')
    await click('/first')
    await click('/second')

    reloadPage()

    expect(assign).toHaveBeenCalledWith(`${window.location.origin}/second`)
  })

  it('reloads the current view when a later navigation has already finished', async () => {
    start('/')
    await click('/first')
    await router.navigate('/open')

    reloadPage()

    expect(assign).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads the current view when nothing is pending', () => {
    start('/')

    reloadPage()

    expect(assign).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  // The address already names the view, and there is no navigation to read.
  it('reloads the view a direct link opens while its file is still loading', () => {
    start('/direct?tab=list#dogs')

    reloadPage()

    expect(assign).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  // Assigning an address that differs only by its hash scrolls the page instead of loading it.
  it('reloads when the target differs from the address only by its hash', async () => {
    start('/direct?tab=list')
    await click('/direct?tab=list#dogs')

    reloadPage()

    expect(assign).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalledTimes(1)
  })

  // The router refuses such a path itself; the address is safe also without that.
  it('stays on the site when the path looks like another host', async () => {
    start('/')
    await click('/clicked')
    followRouter({ createHref: () => '//example.com/x', state: router.state })

    reloadPage()

    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith(`${window.location.origin}//example.com/x`)
  })

  // The page left behind runs the old version, and the back button can bring it back as it was.
  it.each([
    ['reloads a page the browser brings back from its cache', true, 1],
    ['leaves an ordinary page show alone', false, 0],
  ])('%s after opening the clicked view', async (_, persisted, reloads) => {
    start('/')
    await click('/clicked')
    reloadPage()

    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }))

    expect(reload).toHaveBeenCalledTimes(reloads)
    expect(assign).toHaveBeenCalledTimes(1)
  })
})
