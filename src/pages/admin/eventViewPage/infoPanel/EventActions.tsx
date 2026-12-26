import AddCircleOutline from '@mui/icons-material/AddCircleOutlined'
import FormatListBulleted from '@mui/icons-material/FormatListBulleted'
import FormatListNumberedOutlined from '@mui/icons-material/FormatListNumberedOutlined'
import GroupsOutlined from '@mui/icons-material/GroupsOutlined'
import MailOutline from '@mui/icons-material/MailOutlined'
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { Path } from '@/routeConfig'
import { useOpenEventViewDialog } from '../../state'
import { actionButtonSx, sectionSx } from './styles'

interface Props {
  readonly eventFinished: boolean
  readonly eventId: string
  readonly hasRegistrations?: boolean
}

/**
 * What the panel offers apart from the trial's own steps. Scoring is a step, not a general action, so
 * defining the posts and entering the results live in the results section (KOE-1354).
 */
const EventActions = ({ eventFinished, eventId, hasRegistrations }: Props) => {
  const { t } = useTranslation()
  const openDialog = useOpenEventViewDialog()

  return (
    <Box sx={sectionSx}>
      <Typography
        variant="overline"
        sx={{
          color: 'text.secondary',
          display: 'block',
          pt: 1,
          px: 1.5,
        }}
      >
        {t('eventManagement.actions')}
      </Typography>
      <Stack spacing={1} sx={{ p: 1 }}>
        <Button
          fullWidth
          onClick={() => openDialog({ kind: 'details' })}
          startIcon={<FormatListBulleted />}
          sx={actionButtonSx}
          variant="outlined"
        >
          {t('eventManagement.showEventDetails')}
        </Button>
        <Button
          disabled={eventFinished}
          fullWidth
          onClick={() => openDialog({ kind: 'create' })}
          startIcon={<AddCircleOutline />}
          sx={actionButtonSx}
          variant="outlined"
        >
          {t('createRegistration')}
        </Button>
        <Button
          disabled={!hasRegistrations}
          fullWidth
          onClick={() => openDialog({ kind: 'recipients' })}
          startIcon={<MailOutline />}
          sx={actionButtonSx}
          variant="outlined"
        >
          {t('eventManagement.message.action')}
        </Button>
        <Button
          fullWidth
          href={Path.admin.startList(eventId)}
          startIcon={<FormatListNumberedOutlined />}
          sx={actionButtonSx}
          target="_blank"
          variant="outlined"
        >
          {t('eventManagement.startList.secretary')}
        </Button>
        {/* Any event can run a team competition, so the teams are always there to define (KOE-1714). */}
        <Button
          fullWidth
          href={Path.admin.teams(eventId)}
          startIcon={<GroupsOutlined />}
          sx={actionButtonSx}
          variant="outlined"
        >
          {t('eventManagement.teams')}
        </Button>
        <Button
          fullWidth
          href={Path.admin.eventPaymentReport(eventId)}
          startIcon={<ReceiptLongOutlined />}
          sx={actionButtonSx}
          variant="outlined"
        >
          {t('paymentReport.title')}
        </Button>
      </Stack>
    </Box>
  )
}

export default EventActions
