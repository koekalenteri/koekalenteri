import type { SnackbarKey } from 'notistack'
import type { VersionChange } from '../../serviceWorkerRegistration'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import Stack from '@mui/material/Stack'
import { lightFormat } from 'date-fns/lightFormat'
import { useSnackbar } from 'notistack'
import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { appBuildTime } from '../../lib/client/build'
import { Path } from '../../routeConfig'
import {
  activateServiceWorkerUpdate,
  consumeServiceWorkerUpdated,
  subscribeToReloadWait,
  subscribeToServiceWorkerUpdates,
} from '../../serviceWorkerRegistration'
import SnackbarCloseButton from './SnackbarCloseButton'

interface WhatsNewActionProps {
  readonly snackbarKey: SnackbarKey
  readonly version: string
}

/**
 * The way from the update notice to the release's notes. The notifier sits outside the router, so
 * this is a plain link; the page has just reloaded for the update anyway, so one more full
 * navigation costs nothing (KOE-1398).
 */
const WhatsNewAction = ({ snackbarKey, version }: WhatsNewActionProps) => {
  const { t } = useTranslation()

  return (
    <>
      <Button color="inherit" size="small" href={`${Path.whatsNew}#${version}`}>
        {t('app.whatsNew')}
      </Button>
      <SnackbarCloseButton snackbarKey={snackbarKey} />
    </>
  )
}

const whatsNewAction = (version: string) => (snackbarKey: SnackbarKey) => (
  <WhatsNewAction snackbarKey={snackbarKey} version={version} />
)

/**
 * In development the version number rarely changes, so the build time is the only thing that tells
 * the reloaded build apart from the old one.
 */
const isSameVersion = ({ from, to }: VersionChange) => from === to

interface UpdateNoticeProps {
  readonly versionChange: VersionChange
}

/**
 * The notice's text, translated when it renders rather than when it is enqueued, so it follows any
 * language change while it is on screen. A string translated in the notifier's effect stayed in
 * whatever language i18next had at mount (KOE-1457).
 */
const UpdateNotice = ({ versionChange }: UpdateNoticeProps) => {
  const { t } = useTranslation()

  // The update reloaded the page, so this bundle is the update itself and its own build time is the
  // one to report.
  if (isSameVersion(versionChange)) {
    return t('app.updatedBuild', {
      date: lightFormat(appBuildTime, 'dd.MM.yyyy'),
      time: lightFormat(appBuildTime, 'HH:mm'),
      to: versionChange.to,
    })
  }

  return t('app.updated', versionChange)
}

const updatingKey = 'service-worker-updating'

/**
 * How long the notice stays once the reload has been called: the page is on screen until the next
 * one answers. A page still there after it is one whose next page is slow to answer, or one the user
 * chose to stay on because of unsaved changes.
 */
const updatingLinger = 3_000

const UpdatingNotice = () => {
  const { t } = useTranslation()

  return (
    <Stack component="span" direction="row" spacing={1.5} sx={{ alignItems: 'center' }}>
      <CircularProgress aria-hidden color="inherit" size={18} />
      <span>{t('app.updating')}</span>
    </Stack>
  )
}

function ServiceWorkerUpdateNotifier() {
  const { closeSnackbar, enqueueSnackbar } = useSnackbar()
  const notifiedWorker = useRef<ServiceWorker | undefined>(undefined)

  useEffect(() => {
    const versionChange = consumeServiceWorkerUpdated()
    if (versionChange) {
      // A same-version build has no release notes of its own to link to.
      const action = isSameVersion(versionChange) ? undefined : whatsNewAction(versionChange.to)
      enqueueSnackbar(<UpdateNotice versionChange={versionChange} />, { action, variant: 'success' })
    }

    return subscribeToServiceWorkerUpdates((registration, worker) => {
      if (notifiedWorker.current === worker) return

      notifiedWorker.current = worker
      activateServiceWorkerUpdate(registration, worker)
    })
  }, [enqueueSnackbar])

  useEffect(() => {
    let closing: number | undefined

    const unsubscribe = subscribeToReloadWait((waiting) => {
      window.clearTimeout(closing)
      if (waiting) {
        enqueueSnackbar(<UpdatingNotice />, {
          hideIconVariant: true,
          key: updatingKey,
          persist: true,
          variant: 'info',
        })
      } else {
        closing = window.setTimeout(() => closeSnackbar(updatingKey), updatingLinger)
      }
    })

    return () => {
      window.clearTimeout(closing)
      unsubscribe()
    }
  }, [closeSnackbar, enqueueSnackbar])

  return null
}

export default ServiceWorkerUpdateNotifier
