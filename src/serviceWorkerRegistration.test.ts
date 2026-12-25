import { createMemoryRouter } from 'react-router'

const mockReportError = vi.fn()

vi.mock('./lib/client/error', () => ({
  reportError: mockReportError,
}))

const pendingForever = () => new Promise<never>(() => undefined)

const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker')
const originalCaches = Object.getOwnPropertyDescriptor(window, 'caches')

const mockServiceWorkerContainer = (
  registration: ServiceWorkerRegistration,
  controller: ServiceWorker | null = {} as ServiceWorker
) => {
  const container = new EventTarget() as ServiceWorkerContainer
  Object.defineProperties(container, {
    controller: { configurable: true, value: controller },
    register: { configurable: true, value: vi.fn().mockResolvedValue(registration) },
  })
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container })
  return container
}

const mockRegistration = (waiting: ServiceWorker | null = null, installing: ServiceWorker | null = null) => {
  const registration = new EventTarget() as ServiceWorkerRegistration
  Object.defineProperties(registration, {
    installing: { configurable: true, value: installing },
    waiting: { configurable: true, value: waiting },
  })
  return registration
}

const mockInstallingWorker = () => {
  const worker = new EventTarget() as ServiceWorker
  Object.defineProperty(worker, 'state', { configurable: true, value: 'installing' })
  return worker
}

/** The browser finds a new version: its worker starts to install and the registration says so. */
const startInstall = (registration: ServiceWorkerRegistration, worker: ServiceWorker) => {
  Object.defineProperty(registration, 'installing', { configurable: true, value: worker })
  registration.dispatchEvent(new Event('updatefound'))
}

const setWorkerState = (worker: ServiceWorker, state: ServiceWorkerState) => {
  Object.defineProperty(worker, 'state', { configurable: true, value: state })
  worker.dispatchEvent(new Event('statechange'))
}

describe('serviceWorkerRegistration', () => {
  beforeEach(() => {
    vi.resetModules()
    mockReportError.mockClear()
    window.sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalServiceWorker) {
      Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker)
    } else {
      Reflect.deleteProperty(navigator, 'serviceWorker')
    }
    if (originalCaches) {
      Object.defineProperty(window, 'caches', originalCaches)
    } else {
      Reflect.deleteProperty(window, 'caches')
    }
  })

  it('registers the generated service worker in deployed builds', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const registration = mockRegistration()
    const container = mockServiceWorkerContainer(registration)
    const { registerServiceWorker } = await import('./serviceWorkerRegistration')

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()

    expect(container.register).toHaveBeenCalledWith('/service-worker.js')
  })

  it('does not register on the hot-reload development server', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const registration = mockRegistration()
    const container = mockServiceWorkerContainer(registration)
    const { registerServiceWorker } = await import('./serviceWorkerRegistration')

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()

    expect(container.register).not.toHaveBeenCalled()
  })

  it('reports registration failures', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const error = new Error('registration failed')
    const registration = mockRegistration()
    const container = mockServiceWorkerContainer(registration)
    const register = container.register as import('vitest').Mock
    register.mockRejectedValue(error)
    const { registerServiceWorker } = await import('./serviceWorkerRegistration')

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    await Promise.resolve()

    expect(mockReportError).toHaveBeenCalledWith(error)
  })

  it('reports and activates a waiting update only when requested', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    // The code under test only posts a message; the partial worker double converts here.
    const waitingWorker = { postMessage: vi.fn() } as unknown as ServiceWorker
    const registration = mockRegistration(waitingWorker)
    mockServiceWorkerContainer(registration)
    const { activateServiceWorkerUpdate, registerServiceWorker, subscribeToServiceWorkerUpdates } = await import(
      './serviceWorkerRegistration'
    )
    const listener = vi.fn()
    subscribeToServiceWorkerUpdates(listener)

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()

    expect(listener).toHaveBeenCalledWith(registration, waitingWorker)
    expect(waitingWorker.postMessage).not.toHaveBeenCalled()

    activateServiceWorkerUpdate(registration)
    activateServiceWorkerUpdate(registration)
    expect(waitingWorker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(
      (waitingWorker.postMessage as import('vitest').Mock).mock.calls.filter(
        ([message]) => message.type === 'SKIP_WAITING'
      )
    ).toHaveLength(1)

    const laterListener = vi.fn()
    subscribeToServiceWorkerUpdates(laterListener)
    expect(laterListener).not.toHaveBeenCalled()
  })

  it('reports an applied update once', async () => {
    const { consumeServiceWorkerUpdated, updatedSessionKey } = await import('./serviceWorkerRegistration')
    window.sessionStorage.setItem(updatedSessionKey, JSON.stringify({ from: '1.10.2', to: '1.10.3' }))

    expect(consumeServiceWorkerUpdated()).toEqual({ from: '1.10.2', to: '1.10.3' })
    expect(consumeServiceWorkerUpdated()).toBeUndefined()
  })

  it('reports an update that finishes installing while the app is controlled', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const installingWorker = mockInstallingWorker()
    const registration = mockRegistration()
    mockServiceWorkerContainer(registration)
    const { registerServiceWorker, subscribeToServiceWorkerUpdates } = await import('./serviceWorkerRegistration')
    const listener = vi.fn()
    subscribeToServiceWorkerUpdates(listener)

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    startInstall(registration, installingWorker)
    setWorkerState(installingWorker, 'installed')

    expect(listener).toHaveBeenCalledWith(registration, installingWorker)
  })

  // KOE-1770: `updatefound` has already been for an install that started before the watching did.
  it.each([
    ['without a later updatefound', false],
    ['only once when updatefound follows for the same worker', true],
  ])('reports an update already installing when the watching starts, %s', async (_, updateFound) => {
    vi.stubEnv('NODE_ENV', 'production')
    const installingWorker = mockInstallingWorker()
    const registration = mockRegistration(null, installingWorker)
    mockServiceWorkerContainer(registration)
    const { registerServiceWorker, subscribeToServiceWorkerUpdates } = await import('./serviceWorkerRegistration')
    const listener = vi.fn()
    subscribeToServiceWorkerUpdates(listener)

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    if (updateFound) registration.dispatchEvent(new Event('updatefound'))
    setWorkerState(installingWorker, 'installed')

    expect(listener).toHaveBeenCalledTimes(1)
    expect(listener).toHaveBeenCalledWith(registration, installingWorker)
  })

  it('does not report the service worker during its first install', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const installingWorker = mockInstallingWorker()
    const registration = mockRegistration()
    mockServiceWorkerContainer(registration, null)
    const { registerServiceWorker, subscribeToServiceWorkerUpdates } = await import('./serviceWorkerRegistration')
    const listener = vi.fn()
    subscribeToServiceWorkerUpdates(listener)

    registerServiceWorker()
    window.dispatchEvent(new Event('load'))
    await Promise.resolve()
    startInstall(registration, installingWorker)
    setWorkerState(installingWorker, 'installed')

    expect(listener).not.toHaveBeenCalled()
  })

  describe('when the tab comes back into view', () => {
    const hour = 60 * 60 * 1000

    const setVisibility = (visibilityState: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibilityState })
      document.dispatchEvent(new Event('visibilitychange'))
    }

    const registerWithUpdate = async (update = vi.fn().mockResolvedValue(undefined)) => {
      vi.stubEnv('NODE_ENV', 'production')
      const registration = mockRegistration()
      Object.defineProperty(registration, 'update', { configurable: true, value: update })
      mockServiceWorkerContainer(registration)
      const { registerServiceWorker } = await import('./serviceWorkerRegistration')

      registerServiceWorker()
      window.dispatchEvent(new Event('load'))
      await Promise.resolve()
      return update
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-08T12:00:00Z'))
    })

    afterEach(() => {
      vi.useRealTimers()
      Reflect.deleteProperty(document, 'visibilityState')
    })

    it('asks for a newer service worker after the tab was away for an hour', async () => {
      const update = await registerWithUpdate()

      setVisibility('hidden')
      vi.setSystemTime(new Date('2026-11-08T13:00:00Z'))
      setVisibility('visible')

      expect(update).toHaveBeenCalledTimes(1)
    })

    it('does not ask again within the hour', async () => {
      const update = await registerWithUpdate()

      vi.setSystemTime(Date.now() + hour - 1)
      setVisibility('visible')
      expect(update).not.toHaveBeenCalled()

      vi.setSystemTime(Date.now() + 1)
      setVisibility('visible')
      vi.setSystemTime(Date.now() + hour - 1)
      setVisibility('visible')
      expect(update).toHaveBeenCalledTimes(1)
    })

    it('does not ask while the tab is hidden', async () => {
      const update = await registerWithUpdate()

      vi.setSystemTime(Date.now() + hour)
      setVisibility('hidden')

      expect(update).not.toHaveBeenCalled()
    })

    it('leaves an offline check unreported', async () => {
      const update = await registerWithUpdate(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))

      vi.setSystemTime(Date.now() + hour)
      setVisibility('visible')
      await Promise.resolve()
      await Promise.resolve()

      expect(update).toHaveBeenCalledTimes(1)
      expect(mockReportError).not.toHaveBeenCalled()
    })
  })

  // KOE-1770: the old worker answers a plain reload with the old index.html, so a page whose files
  // the server no longer has must take the new version into use before it reloads.
  describe('reloadWithUpdate', () => {
    const timeLimit = 15_000
    const assign = vi.fn()
    const reload = vi.fn()

    /** A click on a link to a view whose file is still loading. */
    const clickPendingView = async (to: string) => {
      const { followRouter } = await import('./lib/client/navigation')
      const router = createMemoryRouter([
        { element: null, path: '/' },
        { lazy: pendingForever, path: '*' },
      ])
      followRouter(router)
      void router.navigate(to)
      await vi.waitFor(() => expect(router.state.navigation.location).toBeDefined())
    }

    /** A worker that answers its version and records what it was asked. */
    const mockUpdateWorker = (state: ServiceWorkerState) => {
      const worker = mockInstallingWorker()
      const messages: string[] = []
      Object.defineProperties(worker, {
        postMessage: {
          value: ({ type }: { type: string }, ports: MessagePort[] = []) => {
            messages.push(type)
            ports[0]?.postMessage({ version: '99.0.0' })
          },
        },
        state: { configurable: true, value: state },
      })
      return { messages, worker }
    }

    const setup = async ({
      installing = null,
      update = () => Promise.resolve(),
      waiting = null,
    }: {
      installing?: ServiceWorker | null
      update?: () => Promise<void>
      waiting?: ServiceWorker | null
    } = {}) => {
      const registration = mockRegistration(waiting, installing)
      const updateSpy = vi.fn(update)
      Object.defineProperty(registration, 'update', { value: updateSpy })
      const container = mockServiceWorkerContainer(registration)
      const getRegistration = vi.fn().mockResolvedValue(registration)
      Object.defineProperty(container, 'getRegistration', { value: getRegistration })
      return {
        container,
        getRegistration,
        registration,
        update: updateSpy,
        ...(await import('./serviceWorkerRegistration')),
      }
    }

    beforeEach(() => {
      assign.mockClear()
      reload.mockClear()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.spyOn(globalThis, 'location', 'get').mockReturnValue({ ...globalThis.location, assign, reload })
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const settle = () => vi.advanceTimersByTimeAsync(0)

    it('installs and activates the update, and reloads once with the version change stored', async () => {
      const { messages, worker } = mockUpdateWorker('installing')
      const { consumeServiceWorkerUpdated, container, reloadWithUpdate, update } = await setup({ installing: worker })

      const reloaded = reloadWithUpdate()
      await settle()
      expect(update).toHaveBeenCalledTimes(1)
      expect(messages).toEqual([])

      setWorkerState(worker, 'installed')
      await settle()
      expect(messages).toEqual(['GET_VERSION', 'SKIP_WAITING'])
      expect(reload).not.toHaveBeenCalled()

      container.dispatchEvent(new Event('controllerchange'))
      await reloaded
      await vi.advanceTimersByTimeAsync(timeLimit)

      expect(reload).toHaveBeenCalledTimes(1)
      expect(consumeServiceWorkerUpdated()).toEqual({ from: expect.any(String), to: '99.0.0' })
    })

    // KOE-1771: the router changes the address only when the view's file has loaded, so a reload of the
    // address would bring back the view the click was made in.
    it('opens the clicked view when there is no update', async () => {
      const { reloadWithUpdate } = await setup()
      await clickPendingView('/support?a=1#b')

      await reloadWithUpdate()

      expect(assign).toHaveBeenCalledWith(`${window.location.origin}/support?a=1#b`)
      expect(reload).not.toHaveBeenCalled()
    })

    // Offline the clicked view cannot open, but the one on screen comes back from the precache.
    it('reloads the view on screen when the update check fails offline', async () => {
      const { reloadWithUpdate } = await setup({ update: () => Promise.reject(new TypeError('Failed to fetch')) })
      await clickPendingView('/support')

      await reloadWithUpdate()

      expect(assign).not.toHaveBeenCalled()
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('opens the clicked view at the time limit', async () => {
      const { reloadWithUpdate } = await setup({ update: pendingForever })
      await clickPendingView('/support')

      const reloaded = reloadWithUpdate()
      await vi.advanceTimersByTimeAsync(timeLimit)
      await reloaded

      expect(assign).toHaveBeenCalledWith(`${window.location.origin}/support`)
      expect(reload).not.toHaveBeenCalled()
    })

    it('opens the view clicked by the time the update has activated', async () => {
      const { worker } = mockUpdateWorker('installed')
      const { container, reloadWithUpdate } = await setup({ waiting: worker })

      const reloaded = reloadWithUpdate()
      await settle()
      await clickPendingView('/support?a=1#b')
      container.dispatchEvent(new Event('controllerchange'))
      await reloaded

      expect(assign).toHaveBeenCalledWith(`${window.location.origin}/support?a=1#b`)
      expect(reload).not.toHaveBeenCalled()
    })

    it('opens the clicked view when an update activates in the background', async () => {
      const { worker } = mockUpdateWorker('installed')
      const { activateServiceWorkerUpdate, container, registration } = await setup({ waiting: worker })
      await clickPendingView('/support')

      activateServiceWorkerUpdate(registration)
      container.dispatchEvent(new Event('controllerchange'))
      await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(1))

      expect(assign).toHaveBeenCalledWith(`${window.location.origin}/support`)
      expect(reload).not.toHaveBeenCalled()
    })

    it('tells its subscribers when the wait starts and ends', async () => {
      const { worker } = mockUpdateWorker('installing')
      const { reloadWithUpdate, subscribeToReloadWait } = await setup({ installing: worker })
      const early = vi.fn()
      const gone = vi.fn()
      subscribeToReloadWait(early)
      subscribeToReloadWait(gone)()
      expect(early).not.toHaveBeenCalled()

      const reloaded = reloadWithUpdate()
      void reloadWithUpdate()
      expect(early).toHaveBeenCalledTimes(1)
      expect(early).toHaveBeenLastCalledWith(true)

      // Lazy views load before React mounts, so the wait may be running when the subscriber comes.
      const late = vi.fn()
      subscribeToReloadWait(late)
      expect(late).toHaveBeenCalledTimes(1)
      expect(late).toHaveBeenLastCalledWith(true)

      await settle()
      setWorkerState(worker, 'redundant')
      await reloaded
      expect(early).toHaveBeenCalledTimes(2)
      expect(early).toHaveBeenLastCalledWith(false)
      expect(late).toHaveBeenCalledTimes(2)
      expect(late).toHaveBeenLastCalledWith(false)
      expect(gone).not.toHaveBeenCalled()
    })

    it('has no wait to tell of when an update activates in the background', async () => {
      const { worker } = mockUpdateWorker('installed')
      const { activateServiceWorkerUpdate, container, registration, subscribeToReloadWait } = await setup({
        waiting: worker,
      })
      const listener = vi.fn()
      subscribeToReloadWait(listener)

      activateServiceWorkerUpdate(registration)
      container.dispatchEvent(new Event('controllerchange'))
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))

      expect(listener).not.toHaveBeenCalled()
    })

    it('activates an update that is already waiting', async () => {
      const { messages, worker } = mockUpdateWorker('installed')
      const { container, reloadWithUpdate } = await setup({ waiting: worker })

      const reloaded = reloadWithUpdate()
      await settle()
      expect(messages).toContain('SKIP_WAITING')
      expect(reload).not.toHaveBeenCalled()

      container.dispatchEvent(new Event('controllerchange'))
      await reloaded
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('activates the version being installed rather than an older one that waits', async () => {
      const older = mockUpdateWorker('installed')
      const newest = mockUpdateWorker('installing')
      const { container, reloadWithUpdate } = await setup({ installing: newest.worker, waiting: older.worker })

      const reloaded = reloadWithUpdate()
      await settle()
      expect(newest.messages).toEqual([])

      setWorkerState(newest.worker, 'installed')
      await settle()
      expect(newest.messages).toContain('SKIP_WAITING')
      expect(older.messages).toEqual([])

      container.dispatchEvent(new Event('controllerchange'))
      await reloaded
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('leaves the reload to the activation the update notifier has started', async () => {
      const { messages, worker } = mockUpdateWorker('installed')
      const { activateServiceWorkerUpdate, container, registration, reloadWithUpdate } = await setup({
        waiting: worker,
      })
      activateServiceWorkerUpdate(registration)

      const reloaded = reloadWithUpdate()
      // The worker is already past waiting when the update check answers.
      setWorkerState(worker, 'activating')
      await settle()
      expect(reload).not.toHaveBeenCalled()

      container.dispatchEvent(new Event('controllerchange'))
      await reloaded
      await vi.advanceTimersByTimeAsync(timeLimit)

      expect(messages.filter((type) => type === 'SKIP_WAITING')).toHaveLength(1)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads right away without service worker support', async () => {
      Reflect.deleteProperty(navigator, 'serviceWorker')
      const { reloadWithUpdate } = await import('./serviceWorkerRegistration')

      await reloadWithUpdate()

      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads right away without a registration', async () => {
      const { getRegistration, reloadWithUpdate, update } = await setup()
      getRegistration.mockResolvedValue(undefined)

      await reloadWithUpdate()

      expect(update).not.toHaveBeenCalled()
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads when there is no update', async () => {
      const { reloadWithUpdate } = await setup()

      await reloadWithUpdate()
      await vi.advanceTimersByTimeAsync(timeLimit)

      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('reloads without a report when the update check fails offline', async () => {
      const { reloadWithUpdate } = await setup({ update: () => Promise.reject(new TypeError('Failed to fetch')) })

      await reloadWithUpdate()

      expect(reload).toHaveBeenCalledTimes(1)
      expect(mockReportError).not.toHaveBeenCalled()
    })

    it('reloads when the install fails', async () => {
      const { messages, worker } = mockUpdateWorker('installing')
      const { reloadWithUpdate } = await setup({ installing: worker })

      const reloaded = reloadWithUpdate()
      await settle()
      setWorkerState(worker, 'redundant')
      await reloaded

      expect(messages).toEqual([])
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it.each(['activating', 'activated'] as const)(
      'reloads when another tab has the worker %s already',
      async (state) => {
        const { messages, worker } = mockUpdateWorker(state)
        const { reloadWithUpdate } = await setup({ waiting: worker })

        await reloadWithUpdate()

        expect(messages).toEqual([])
        expect(reload).toHaveBeenCalledTimes(1)
      }
    )

    it.each([
      ['the update check hangs', () => ({ update: () => new Promise<void>(() => undefined) })],
      ['the install hangs', () => ({ installing: mockUpdateWorker('installing').worker })],
      ['the activation never comes', () => ({ waiting: mockUpdateWorker('installed').worker })],
    ])('reloads at the time limit when %s', async (_, options) => {
      const { reloadWithUpdate } = await setup(options())

      const reloaded = reloadWithUpdate()
      await vi.advanceTimersByTimeAsync(timeLimit - 1)
      expect(reload).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(1)
      await reloaded
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('joins a call that is already running', async () => {
      const { worker } = mockUpdateWorker('installing')
      const { reloadWithUpdate, update } = await setup({ installing: worker })

      const calls = [reloadWithUpdate(), reloadWithUpdate()]
      await settle()
      setWorkerState(worker, 'redundant')
      await Promise.all(calls)

      expect(update).toHaveBeenCalledTimes(1)
      expect(reload).toHaveBeenCalledTimes(1)
    })

    it('adds no reload to one the activation made while the update check was under way', async () => {
      const { worker } = mockUpdateWorker('installed')
      let finishUpdate = () => {}
      const update = () =>
        new Promise<void>((resolve) => {
          finishUpdate = resolve
        })
      const { activateServiceWorkerUpdate, container, registration, reloadWithUpdate } = await setup({ update })

      const reloaded = reloadWithUpdate()
      await settle()
      activateServiceWorkerUpdate(registration, worker)
      container.dispatchEvent(new Event('controllerchange'))
      await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
      finishUpdate()
      await reloaded

      expect(reload).toHaveBeenCalledTimes(1)
    })

    // The user may keep the page when the browser asks about leaving it.
    it('starts again when the page is still there after the reload', async () => {
      const { reloadWithUpdate, update } = await setup()

      await reloadWithUpdate()
      await reloadWithUpdate()

      expect(update).toHaveBeenCalledTimes(2)
      expect(reload).toHaveBeenCalledTimes(2)
    })

    it('starts again when the page is still there after the reload of an activation', async () => {
      const { worker } = mockUpdateWorker('installed')
      const { container, registration, reloadWithUpdate } = await setup({ waiting: worker })

      const reloaded = reloadWithUpdate()
      await settle()
      container.dispatchEvent(new Event('controllerchange'))
      await reloaded
      expect(reload).toHaveBeenCalledTimes(1)

      const next = mockUpdateWorker('installed')
      Object.defineProperty(registration, 'waiting', { configurable: true, value: next.worker })
      const reloadedAgain = reloadWithUpdate()
      await settle()
      expect(next.messages).toContain('SKIP_WAITING')

      container.dispatchEvent(new Event('controllerchange'))
      await reloadedAgain
      expect(reload).toHaveBeenCalledTimes(2)
    })
  })

  it('unregisters the service worker for rollback builds', async () => {
    const registration = mockRegistration()
    const unregister = vi.fn().mockResolvedValue(true)
    Object.defineProperty(registration, 'unregister', { configurable: true, value: unregister })
    const container = mockServiceWorkerContainer(registration)
    Object.defineProperty(container, 'getRegistrations', {
      configurable: true,
      value: vi.fn().mockResolvedValue([registration]),
    })
    const cacheKeys = vi.fn().mockResolvedValue(['workbox-precache'])
    const cacheDelete = vi.fn().mockResolvedValue(true)
    Object.defineProperty(window, 'caches', {
      configurable: true,
      value: { delete: cacheDelete, keys: cacheKeys },
    })
    const { unregisterServiceWorker } = await import('./serviceWorkerRegistration')

    await unregisterServiceWorker()

    expect(container.getRegistrations).toHaveBeenCalled()
    expect(unregister).toHaveBeenCalled()
    expect(cacheKeys).toHaveBeenCalled()
    expect(cacheDelete).toHaveBeenCalledWith('workbox-precache')
  })
})
