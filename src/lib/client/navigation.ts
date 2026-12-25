import type { DataRouter } from 'react-router'

type NavigatingRouter = Pick<DataRouter, 'createHref' | 'state'>

let appRouter: NavigatingRouter | undefined

/** Indirection for browser-level redirects. */
export function redirectTo(url: string) {
  globalThis.location.assign(url)
}

/** Tells `reloadPage` which router knows the view the user is on the way to. */
export const followRouter = (router: NavigatingRouter) => {
  appRouter = router
}

/**
 * The address of a clicked view whose files are still loading. The router puts it on the address bar
 * only once they have loaded.
 */
const pendingAddress = () => {
  const target = appRouter?.state.navigation.location
  if (!appRouter || !target) return undefined

  const { origin, pathname, search } = globalThis.location
  // With the origin in front a path that starts with two slashes stays on this site.
  const url = new URL(`${origin}${appRouter.createHref(target)}`)
  // An address that differs only by its hash would scroll the page instead of loading it.
  return url.pathname === pathname && url.search === search ? undefined : url.href
}

const reloadRestoredPage = ({ persisted }: PageTransitionEvent) => {
  if (persisted) globalThis.location.reload()
}

/**
 * Loads the page again, in the view the user has clicked if it has not opened yet (KOE-1771). The
 * address bar is left alone until the load: when the user answers the browser's question by staying,
 * it still names the view on screen.
 */
export const reloadPage = () => {
  const address = pendingAddress()
  if (!address) {
    globalThis.location.reload()
    return
  }

  // Unlike a reload this leaves the page in the history, and the browser may bring it back from its
  // cache as it was: running the version whose files are gone.
  globalThis.addEventListener('pageshow', reloadRestoredPage)
  redirectTo(address)
}
