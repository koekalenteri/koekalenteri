import { useEffect } from 'react'
import { useWebSocketContext } from './useWebSocketContext'

/**
 * Subscribe to the admin channel on the shared WebSocket.
 *
 * The subscription is **sticky**: it is made on mount, sent once the server knows
 * the user, and NOT cleaned up on unmount. Once an admin opens the admin section, admin event patches keep
 * arriving regardless of which page they navigate to, keeping State atoms
 * up-to-date in the background until logout / token expiry. Its acknowledgement on a new connection
 * is what brings in what the socket missed (`rereadHeldAdminEventsAtom`, KOE-1698).
 *
 * Must be rendered inside `WebSocketProvider`.
 */
export function useAdminSubscription() {
  const { subscribeAdmin } = useWebSocketContext()

  useEffect(() => {
    subscribeAdmin()
    // No cleanup — subscription is intentionally sticky for the session
  }, [subscribeAdmin])
}
