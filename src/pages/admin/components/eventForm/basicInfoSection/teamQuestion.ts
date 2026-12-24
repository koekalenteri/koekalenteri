import type { DogEvent, Patch } from '@/types'
import type { BasicInfoEvent } from '../types'
import { mayAskTeam, withoutTeamQuestion } from '@/lib/event'

type TeamQuestionPatch = Pick<Patch<DogEvent>, 'teamCompetition'>

/**
 * The change that has the entry form ask for the team or not (KOE-1761), the other settings of the
 * competition kept: the form merges it into them, so the question goes as a null.
 */
export const teamQuestionPatch = (
  teamCompetition: BasicInfoEvent['teamCompetition'],
  asks: boolean
): TeamQuestionPatch => {
  if (asks) return { teamCompetition: { askAtEntry: true } }
  return { teamCompetition: withoutTeamQuestion(teamCompetition ?? {}) ? { askAtEntry: null } : null }
}

/**
 * What a change of type does to the question: a trial that becomes an official one, by its name or by the
 * type table's mark (`official`), stops asking.
 */
export const teamQuestionOfNewType = (
  teamCompetition: BasicInfoEvent['teamCompetition'],
  eventType: string | undefined,
  official: boolean
): TeamQuestionPatch =>
  teamCompetition?.askAtEntry && !mayAskTeam({ eventType }, undefined, official)
    ? teamQuestionPatch(teamCompetition, false)
    : {}
