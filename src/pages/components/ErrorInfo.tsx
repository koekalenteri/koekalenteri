import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { isRouteErrorResponse, useAsyncError, useRouteError } from 'react-router'
import { isChunkLoadError } from '../../lib/client/lazy'
import { recordError } from '../../lib/client/rum'
import { reloadWithUpdate } from '../../serviceWorkerRegistration'
import LinkButton from './LinkButton'

interface ActionsProps {
  readonly label: string
  readonly loading?: boolean
  readonly onClick: () => void
}

const Actions = ({ label, loading, onClick }: ActionsProps) => {
  const { t } = useTranslation()

  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <Button loading={loading} onClick={onClick} variant="contained">
        {label}
      </Button>
      <LinkButton to="/" text={t('goHome')}></LinkButton>
    </Stack>
  )
}

/** Taking the new version into use can take seconds, so the button shows it is working until the page reloads. */
const UpdateActions = () => {
  const { t } = useTranslation()
  const [updating, setUpdating] = useState(false)

  const update = () => {
    setUpdating(true)
    void reloadWithUpdate()
  }

  return <Actions label={t('error.reloadPage')} loading={updating} onClick={update} />
}

const reload = () => globalThis.location.reload()

export const ErrorInfo = () => {
  const { t } = useTranslation()
  const routeError = useRouteError()
  const asyncError = useAsyncError()
  const error = routeError ?? asyncError

  useEffect(() => {
    recordError(error)
  })

  if (isRouteErrorResponse(error) || error instanceof Response) {
    return (
      <>
        <Typography variant="h1">{error.status}</Typography>
        <Typography variant="body1">{error.statusText}</Typography>
        {'data' in error && error.data?.message && <p>{error.data.message}</p>}
        <LinkButton to="/" text={t('goHome')}></LinkButton>
      </>
    )
  }

  // A chunk that still fails once the reload guard has had its go (`reloadOnChunkLoadError`) is
  // almost always one a new version of the app has replaced, so the page says that (KOE-1755).
  if (isChunkLoadError(error)) {
    return (
      <>
        <Typography variant="h1">{t('error.appUpdated')}</Typography>
        <Typography variant="body1" sx={{ maxWidth: 600, mb: 2, textAlign: 'center' }}>
          {t('error.appUpdatedInfo')}
        </Typography>
        <UpdateActions />
      </>
    )
  }

  // Anything that lands here is a failure the page cannot recover from on its own -- a load that
  // gave up, a render that threw -- and most of them pass on a second attempt. Without something to
  // press, the only way on from here is knowing that a reload is worth trying (KOE-1463).
  return (
    <>
      <Typography variant="h1">{t('error.somethingWentWrong')}</Typography>
      <Actions label={t('error.tryAgain')} onClick={reload} />
    </>
  )
}
