import type { ChangeEvent } from 'react'
import type { BasicInfoEvent, SectionProps } from '../types'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import Grid from '@mui/material/Grid'
import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { mayAskTeam } from '@/lib/event'
import { teamQuestionPatch } from './teamQuestion'

interface Props extends Pick<SectionProps, 'disabled' | 'onChange'> {
  readonly eventType: BasicInfoEvent['eventType']
  /** Whether the event type table marks the type official. */
  readonly official?: boolean
  readonly teamCompetition: BasicInfoEvent['teamCompetition']
}

/**
 * Whether the trial is a team competition, whose entry form asks for the dog's team (KOE-1761): an
 * unofficial trial's choice. An official trial that asks from before has it until it is taken off.
 */
export default function TeamCompetitionChoice({ disabled, eventType, official, onChange, teamCompetition }: Props) {
  const { t } = useTranslation()
  const asks = !!teamCompetition?.askAtEntry
  const handleChange = useCallback(
    (_e: ChangeEvent<HTMLInputElement>, checked: boolean) => onChange?.(teamQuestionPatch(teamCompetition, checked)),
    [onChange, teamCompetition]
  )

  if (!asks && (!eventType || !mayAskTeam({ eventType }, undefined, official))) return null

  return (
    <Grid container spacing={1}>
      <Grid sx={{ width: 600 }}>
        <FormControlLabel
          control={<Checkbox checked={asks} disabled={disabled} name="teamCompetition" onChange={handleChange} />}
          label={t('event.teamCompetition')}
        />
      </Grid>
    </Grid>
  )
}
