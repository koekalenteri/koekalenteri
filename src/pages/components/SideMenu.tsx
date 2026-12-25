import type { Theme } from '@mui/material'
import type { MigrationResult } from '../../api/migrate'
import Accessibility from '@mui/icons-material/Accessibility'
import EmojiEventsOutlined from '@mui/icons-material/EmojiEventsOutlined'
import Event from '@mui/icons-material/Event'
import HandymanOutlined from '@mui/icons-material/HandymanOutlined'
import Logout from '@mui/icons-material/Logout'
import MailOutline from '@mui/icons-material/MailOutlined'
import PersonOutline from '@mui/icons-material/PersonOutlined'
import QueryStatsOutlined from '@mui/icons-material/QueryStatsOutlined'
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined'
import SupervisorAccount from '@mui/icons-material/SupervisorAccount'
import Support from '@mui/icons-material/Support'
import { useMediaQuery } from '@mui/material'
import Box from '@mui/material/Box'
import Divider from '@mui/material/Divider'
import { useAtomValue } from 'jotai'
import { useSnackbar } from 'notistack'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { runMigrations } from '../../api/migrate'
import { HEADER_HEIGHT } from '../../assets/Theme'
import { Path } from '../../routeConfig'
import { isAdminAtom, validIdTokenAtom } from '../state'
import { useUserActions } from '../state/user/actions'
import DrawerItem from './sideMenu/DrawerItem'
import DrawerList from './sideMenu/DrawerList'
import MiniDrawer from './sideMenu/MiniDrawer'

interface Props {
  readonly open?: boolean
  readonly onClose: () => void
}

const formatMigrationResults = (results: MigrationResult[]) =>
  ['Migrations completed', ...results.map(({ count, name }) => `${name}: ${count}`)].join('\n')

export function SideMenu({ open, onClose }: Props) {
  const md = useMediaQuery((theme: Theme) => theme.breakpoints.up('md'))
  const lg = useMediaQuery((theme: Theme) => theme.breakpoints.up('lg'))
  const { t } = useTranslation()
  const actions = useUserActions()
  const isAdmin = useAtomValue(isAdminAtom)
  const token = useAtomValue(validIdTokenAtom)
  const { enqueueSnackbar } = useSnackbar()

  const handleRunMigrations = useCallback(async () => {
    const { data: results } = await runMigrations(token)

    enqueueSnackbar(formatMigrationResults(results), { persist: true, variant: 'success' })
  }, [enqueueSnackbar, token])

  return (
    <MiniDrawer
      variant={md ? 'permanent' : 'temporary'}
      open={lg || open}
      ModalProps={{
        keepMounted: true,
      }}
      // Below `md` the drawer is a modal dialog, and a dialog needs a name of its own: without this
      // a screen reader announces the whole menu as an unnamed dialog.
      slotProps={{ paper: { 'aria-label': t('adminMenu') } }}
      onClose={onClose}
    >
      <Box sx={{ height: HEADER_HEIGHT, minHeight: HEADER_HEIGHT }} />
      <DrawerList>
        <DrawerItem to={Path.admin.events} onClick={onClose} text={t('events')} icon={<Event />} />
        <DrawerItem to={Path.admin.judges} onClick={onClose} text={t('judges')} icon={<Accessibility />} />
        <DrawerItem to={Path.admin.officials} onClick={onClose} text={t('officials')} icon={<SupervisorAccount />} />
        <DrawerItem to={Path.admin.users} onClick={onClose} text={t('users')} icon={<PersonOutline />} />
        <DrawerItem
          to={Path.admin.stats}
          onClick={onClose}
          text={t('stats.admin.overviewTitle')}
          icon={<QueryStatsOutlined />}
        />
        <DrawerItem
          to={Path.admin.paymentReport}
          onClick={onClose}
          text={t('paymentReport.title')}
          icon={<ReceiptLongOutlined />}
        />
      </DrawerList>
      <Divider />
      <DrawerList>
        <DrawerItem text={t('logout')} icon={<Logout />} onClick={async () => actions.signOut()} />
      </DrawerList>
      <Box sx={{ flex: 1, flexGrow: 1, minHeight: '32px' }} />
      {isAdmin && (
        <>
          <Divider>admin section</Divider>
          <DrawerList>
            <DrawerItem to={Path.admin.orgs} onClick={onClose} text={t('organizations')} icon={<Support />} />
            <DrawerItem
              to={Path.admin.eventTypes}
              onClick={onClose}
              text={t('eventTypes')}
              icon={<EmojiEventsOutlined />}
            />
            <DrawerItem
              to={Path.admin.emailTemplates}
              onClick={onClose}
              text={t('emailTemplates')}
              icon={<MailOutline />}
            />
            <DrawerItem
              to={Path.admin.eventBreakdown}
              onClick={onClose}
              text={t('stats.admin.eventBreakdownTitle')}
              icon={<QueryStatsOutlined />}
            />
            <DrawerItem onClick={handleRunMigrations} text="Run migrations" icon={<HandymanOutlined />} />
          </DrawerList>
        </>
      )}
    </MiniDrawer>
  )
}
