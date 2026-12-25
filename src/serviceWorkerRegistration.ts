import { reportError } from './lib/client/error'
import { reloadPage } from './lib/client/navigation'
import { appVersion } from './lib/version'

type UpdateListener = (registration: ServiceWorkerRegistration, worker: ServiceWorker) => void
type ReloadWaitListener = (waiting: boolean) => void

const updateListeners = new Set<UpdateListener>()
const reloadWaitListeners = new Set<ReloadWaitListener>()
let waitingUpdate: { registration: ServiceWorkerRegistration; worker: ServiceWorker } | undefined
/** The activation this page has asked for, until the reload that ends it has been called. */
let activation: Promise<void> | undefined
let reloadedByActivation = false
let runningReload: Promise<void> | undefined
let watchingControllerChanges = false
/** Where the version change waits across the update's reload, for the notice after it. */
export const updatedSessionKey = 'service-worker-updated'

export type VersionChange = {
  from: string
  to: string
}

const getServiceWorkerVersion = (worker: ServiceWorker) => {
  if (typeof window.MessageChannel !== 'function') return Promise.resolve(appVersion)

  return new Promise<string>((resolve) => {
    const messageChannel = new window.MessageChannel()
    let timeout: number
    const finish = (version: string) => {
      window.clearTimeout(timeout)
      messageChannel.port1.close()
      messageChannel.port2.close()
      resolve(version)
    }
    timeout = window.setTimeout(() => finish(appVersion), 1000)

    messageChannel.port1.onmessage = (event) => {
      finish(typeof event.data?.version === 'string' ? event.data.version : appVersion)
    }
    worker.postMessage({ type: 'GET_VERSION' }, [messageChannel.port2])
  })
}

const clearWaitingUpdate = () => {
  waitingUpdate = undefined
}

const watchControllerChanges = () => {
  if (watchingControllerChanges) return

  watchingControllerChanges = true
  navigator.serviceWorker.addEventListener('controllerchange', clearWaitingUpdate)
}

const notifyUpdate = (registration: ServiceWorkerRegistration, worker: ServiceWorker) => {
  waitingUpdate = { registration, worker }
  updateListeners.forEach((listener) => {
    listener(registration, worker)
  })
}

/**
 * The browser looks for a newer service worker only on a real page load, and the app's own routing
 * never makes one, so a tab left open for days kept running the version it was opened with. Coming
 * back to the tab asks again, at most this often; the found update then reloads the page as any
 * other does, before the user has done anything with the old one.
 */
const updateCheckInterval = 60 * 60 * 1000

const checkForUpdateOnReturn = (registration: ServiceWorkerRegistration) => {
  // Registering just checked, so the first return within the interval has nothing new to ask.
  let lastCheck = Date.now()

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || Date.now() - lastCheck < updateCheckInterval) return

    lastCheck = Date.now()
    // Offline the check rejects; the next return asks again, so the failure has nothing to report.
    registration.update().catch(() => undefined)
  })
}

const watchRegistration = (registration: ServiceWorkerRegistration) => {
  checkForUpdateOnReturn(registration)

  if (registration.waiting && navigator.serviceWorker.controller) {
    notifyUpdate(registration, registration.waiting)
  }

  let followedWorker: ServiceWorker | undefined
  const followInstall = () => {
    const installingWorker = registration.installing
    if (!installingWorker || installingWorker === followedWorker) return

    followedWorker = installingWorker
    installingWorker.addEventListener('statechange', () => {
      if (installingWorker.state === 'installed' && navigator.serviceWorker.controller) {
        notifyUpdate(registration, installingWorker)
      }
    })
  }

  // An install already under way has had its `updatefound`.
  followInstall()
  registration.addEventListener('updatefound', followInstall)
}

export const registerServiceWorker = () => {
  if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return

  window.addEventListener(
    'load',
    () => {
      watchControllerChanges()
      navigator.serviceWorker
        .register(`${process.env.PUBLIC_URL}/service-worker.js`)
        .then(watchRegistration)
        .catch(reportError)
    },
    { once: true }
  )
}

export const subscribeToServiceWorkerUpdates = (listener: UpdateListener) => {
  updateListeners.add(listener)
  if (waitingUpdate) listener(waitingUpdate.registration, waitingUpdate.worker)

  return () => {
    updateListeners.delete(listener)
  }
}

const reloadOnControllerChange = (updatedVersion: Promise<string>) =>
  new Promise<void>((resolve) => {
    navigator.serviceWorker.addEventListener(
      'controllerchange',
      async () => {
        try {
          const versionChange: VersionChange = {
            from: appVersion,
            to: await updatedVersion,
          }
          window.sessionStorage.setItem(updatedSessionKey, JSON.stringify(versionChange))
        } catch (error) {
          reportError(error)
        }
        reloadedByActivation = true
        activation = undefined
        reloadPage()
        resolve()
      },
      { once: true }
    )
  })

export const activateServiceWorkerUpdate = (registration: ServiceWorkerRegistration, updateWorker?: ServiceWorker) => {
  const worker = updateWorker ?? registration.waiting
  if (!worker || activation) return

  clearWaitingUpdate()
  activation = reloadOnControllerChange(getServiceWorkerVersion(worker))
  worker.postMessage({ type: 'SKIP_WAITING' })
}

/**
 * Resolves once the worker's install is over: true when it waits to be activated, false when the
 * install failed or another tab has activated the worker already.
 */
const isReadyToActivate = (worker: ServiceWorker) =>
  new Promise<boolean>((resolve) => {
    const check = () => {
      if (worker.state !== 'installing') resolve(worker.state === 'installed')
    }
    worker.addEventListener('statechange', check)
    check()
  })

const activateNewestVersion = async () => {
  if (!('serviceWorker' in navigator)) return

  // Not `register()`: on a page loaded during an install it answers only when the install is over.
  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) return

  await registration.update()
  const worker = registration.installing ?? registration.waiting
  if (worker && (await isReadyToActivate(worker))) activateServiceWorkerUpdate(registration, worker)
}

/**
 * Long enough to install a version on a slow connection, short enough to wait for on a page that
 * does not answer the click.
 */
const updateTimeLimit = 15_000

/** Resolves to false when the update check failed, which is what it does offline. */
const takeNewestVersionIntoUse = async () => {
  let checked = true
  try {
    await activateNewestVersion()
  } catch {
    checked = false
  }
  await activation
  return checked
}

const reloadAfterUpdate = async () => {
  reloadedByActivation = false
  let timer: number | undefined
  const timeLimit = new Promise<boolean>((resolve) => {
    timer = window.setTimeout(() => resolve(true), updateTimeLimit)
  })

  const checked = await Promise.race([takeNewestVersionIntoUse(), timeLimit])
  window.clearTimeout(timer)
  if (reloadedByActivation) return

  if (checked) {
    reloadPage()
  } else {
    // The clicked view cannot open without a connection, but the one on screen comes back from the
    // service worker's cache.
    window.location.reload()
  }
}

/**
 * Reloads the page in the newest version, in the view the user has clicked. The installed service
 * worker answers a plain reload with the index.html it was installed with, so a page whose files a
 * deploy has removed from the server comes back as the same page, missing the same files, until the
 * new version is in use (KOE-1770).
 * Without an update to take, or when taking it passes the time limit, the clicked view opens in the
 * version in use. When the update check fails, as it does offline, the view on screen reloads.
 * Resolves once the reload has been called; a call during another joins it.
 */
export const reloadWithUpdate = () => {
  if (!runningReload) {
    runningReload = reloadAfterUpdate().finally(() => {
      runningReload = undefined
      tellReloadWait(false)
    })
    tellReloadWait(true)
  }
  return runningReload
}

const tellReloadWait = (waiting: boolean) => {
  reloadWaitListeners.forEach((listener) => {
    listener(waiting)
  })
}

/**
 * Tells the listener when `reloadWithUpdate` starts to wait for the new version, at once if it
 * already does, and when it has called the reload.
 */
export const subscribeToReloadWait = (listener: ReloadWaitListener) => {
  reloadWaitListeners.add(listener)
  if (runningReload) listener(true)

  return () => {
    reloadWaitListeners.delete(listener)
  }
}

export const consumeServiceWorkerUpdated = (): VersionChange | undefined => {
  try {
    const storedVersionChange = window.sessionStorage.getItem(updatedSessionKey)
    window.sessionStorage.removeItem(updatedSessionKey)
    if (!storedVersionChange) return undefined

    const versionChange: unknown = JSON.parse(storedVersionChange)
    if (
      typeof versionChange === 'object' &&
      versionChange !== null &&
      'from' in versionChange &&
      typeof versionChange.from === 'string' &&
      'to' in versionChange &&
      typeof versionChange.to === 'string'
    ) {
      return { from: versionChange.from, to: versionChange.to }
    }
    return undefined
  } catch (error) {
    reportError(error)
    return undefined
  }
}

export const unregisterServiceWorker = async () => {
  if (!('serviceWorker' in navigator)) return

  try {
    const registrations = await navigator.serviceWorker.getRegistrations()
    await Promise.all(registrations.map((registration) => registration.unregister()))

    if ('caches' in window) {
      const cacheNames = await window.caches.keys()
      await Promise.all(cacheNames.map((cacheName) => window.caches.delete(cacheName)))
    }
  } catch (error) {
    reportError(error)
  }
}
