import type { TFunction } from 'i18next'
import type { FormatOwner } from '@/lib/event'
import type { ClassKey, EventResultVersion, PublicJudge, ResultConflict } from '@/types'
import Button from '@mui/material/Button'
import Dialog from '@mui/material/Dialog'
import DialogActions from '@mui/material/DialogActions'
import DialogContent from '@mui/material/DialogContent'
import DialogContentText from '@mui/material/DialogContentText'
import DialogTitle from '@mui/material/DialogTitle'
import FormControlLabel from '@mui/material/FormControlLabel'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { certificateOf } from '@/lib/certificates'
import { formatTypeOf } from '@/lib/event'
import { formatPoints } from '@/lib/exerciseScoring'
import { shownEventResult } from '@/lib/results'
import {
  byAddress,
  differingExercises,
  holdsScore,
  isRecordedTask,
  outcomeDiffers,
  outcomeHeldElsewhere,
  stationTasks,
  stationWriter,
} from '@/lib/resultTasks'
import { AsyncButton } from '../AsyncButton'

/** Which version the secretary decided to keep, per dog. */
export type ConflictChoice = 'stored' | 'mine'

interface Props {
  readonly conflicts: ResultConflict[]
  /** The trial, whose format (`formatTypeOf`) spells the results. */
  readonly event: FormatOwner
  /**
   * The exercises of a dog a post's own view disputes. The row then shows those scores, since a post's
   * version carries no totals and the prize depends on posts it cannot see. Absent where the dispute is
   * over the whole result.
   */
  readonly exercisesOf?: (id: string) => readonly number[]
  readonly registrations: readonly { id: string; class?: ClassKey | null; dog?: { name?: string } }[]
  readonly choices: Record<string, ConflictChoice>
  readonly onChoose: (id: string, choice: ConflictChoice) => void
  readonly onResolve: () => Promise<void>
  readonly onClose: () => void
}

type VersionTask = NonNullable<EventResultVersion['tasks']>[number]

/** What a version is spelled out with: the reader's text and language. */
interface Wording {
  readonly t: TFunction<'translation'>
  readonly language: string
}

const recordedAt = ({ tasks }: EventResultVersion, exercises: readonly number[]): VersionTask[] =>
  stationTasks(tasks, exercises).filter(isRecordedTask).sort(byAddress)

const judgeText = (judges: readonly (PublicJudge | undefined)[], t: TFunction<'translation'>) =>
  t('results.conflictJudge', { judge: [...new Set(judges.map((judge) => judge?.name ?? '–'))].join(' / ') })

/**
 * One exercise's score in a version, its parts summed by eye and a zero's reason beside it: "Rasti 2: 8 + 7 p".
 * The parts are those `partsOf` recorded, one the version lacks being a dash, and the judge is named where the
 * two disagree on who it was.
 */
const exerciseScore = (
  exercise: number,
  version: EventResultVersion,
  other: EventResultVersion,
  partsOf: readonly EventResultVersion[],
  { t, language }: Wording
) => {
  const own = recordedAt(version, [exercise])
  const theirs = recordedAt(other, [exercise])
  const recorded = partsOf.flatMap((source) => recordedAt(source, [exercise])).sort(byAddress)
  const parts = [...new Set(recorded.map((task) => task.part))]
  const points = parts
    .map((part) => own.find((task) => task.part === part)?.points ?? null)
    .map((score) => (score === null ? '–' : formatPoints(score, language)))
    .join(' + ')
  const judgesDiffer = own.some((task) =>
    theirs.some((twin) => holdsScore(task, twin) && task.judge?.name !== twin.judge?.name)
  )
  const judges = own.map((task) => task.judge)
  const notes = [
    ...own.flatMap((task) => (task.zeroFault ? [t(`results.zeroFaults.${task.zeroFault}`)] : [])),
    ...(judgesDiffer ? [judgeText(judges, t)] : []),
  ]
  const note = notes.length ? ` (${notes.join(', ')})` : ''

  return `${t('results.column.task', { number: exercise })}: ${points} p${note}`
}

/** What tells two endings apart beside their cause: the exercise, and a prize still in reach. */
const endingDetails = (
  { elimination, retirement }: EventResultVersion,
  other: EventResultVersion,
  t: TFunction<'translation'>
): string[] => {
  const otherEnding = other.elimination ?? other.retirement
  if (!otherEnding) return []
  const exercise = (elimination ?? retirement)?.exercise
  const inReach = retirement?.couldStillHavePlaced && !other.retirement?.couldStillHavePlaced

  return [
    ...(exercise !== undefined && exercise !== otherEnding.exercise
      ? [t('results.column.task', { number: exercise })]
      : []),
    ...(inReach ? [t('results.couldStillHavePlaced')] : []),
  ]
}

/** How a version says the round ended, where it did. */
const outcomeOf = (version: EventResultVersion, other: EventResultVersion, t: TFunction<'translation'>) => {
  const { elimination, retirement } = version
  if (!elimination && !retirement) return undefined
  const cause = elimination
    ? t(`results.eliminatingFaults.${elimination.fault}`)
    : retirement && t(`results.retirement.${retirement.cause}`)
  const details = endingDetails(version, other, t)

  return details.length ? `${cause} (${details.join(', ')})` : cause
}

/** The certificate of a version, or that it has none: taking one away reads as a choice too (KOE-1704). */
const certificateText = (version: EventResultVersion, t: TFunction<'translation'>) => {
  const certificate = certificateOf(version)
  return certificate ? t(`results.certificates.${certificate}`) : t('results.certificateNone')
}

/**
 * One version of a whole result: the result as Kennelliitto lists it (KOE-1592) with its points where it has
 * them, and then only what the two versions disagree on (KOE-1707), since a whole round would be too long to
 * read.
 */
const describe = (
  version: EventResultVersion,
  other: EventResultVersion,
  { eventClass, eventType }: { eventClass?: string; eventType: string },
  wording: Wording
) => {
  const { t, language } = wording
  return (
    [
      shownEventResult(version.result, eventType, eventClass),
      version.points === undefined ? undefined : `${formatPoints(version.points, language)} p`,
      ...differingExercises(version.tasks, other.tasks).map((exercise) =>
        exerciseScore(exercise, version, other, [version, other], wording)
      ),
      outcomeDiffers(version, other) ? outcomeOf(version, other, t) : undefined,
      version.judge?.name === other.judge?.name ? undefined : judgeText([version.judge], t),
      certificateOf(version) === certificateOf(other) ? undefined : certificateText(version, t),
    ]
      .filter(Boolean)
      .join(' · ') || t('results.conflictNothing')
  )
}

/** One version as a post's own: what the post recorded and how the round ended, or that it holds nothing. */
const describeAtPost = (
  version: EventResultVersion,
  other: EventResultVersion,
  exercises: readonly number[],
  wording: Wording
) => {
  const recorded = [...new Set(recordedAt(version, exercises).map((task) => task.exercise))]
  const scores = recorded.map((exercise) => exerciseScore(exercise, version, other, [version], wording))

  return (
    [...scores, outcomeOf(version, other, wording.t)].filter(Boolean).join(' · ') ||
    wording.t('results.conflictNothing')
  )
}

/**
 * Both versions, side by side, for a person to choose between.
 *
 * The server cannot pick: the two disagree about what the dog did, and only someone who was there
 * knows which is right. Keeping the work on screen until that choice is made is the point — a conflict
 * that simply failed the save would throw away everything the secretary had entered.
 */
export const ConflictDialog = ({
  conflicts,
  event,
  exercisesOf,
  registrations,
  choices,
  onChoose,
  onResolve,
  onClose,
}: Props) => {
  const { t, i18n } = useTranslation()
  const eventType = formatTypeOf(event)
  const registrationOf = (id: string) => registrations.find((reg) => reg.id === id)
  const nameOf = (id: string) => registrationOf(id)?.dog?.name ?? id
  const classOf = (id: string) => registrationOf(id)?.class ?? undefined

  const wording = { language: i18n.language, t }
  const versionOf = (version: EventResultVersion, other: EventResultVersion, id: string) =>
    exercisesOf
      ? describeAtPost(version, other, exercisesOf(id), wording)
      : describe(version, other, { eventClass: classOf(id), eventType }, wording)

  // A post's version is its own tasks', which may have a writer of their own; a post's link gets no names at all.
  // An outcome in dispute that either version has at another post was not that writer's to change, and nothing
  // says whose it was.
  const writerAtPost = ({ stored, submitted }: ResultConflict, exercises: readonly number[]) =>
    outcomeDiffers(stored, submitted) &&
    (outcomeHeldElsewhere(stored, exercises) || outcomeHeldElsewhere(submitted, exercises))
      ? undefined
      : stationWriter(stored.tasks, exercises)

  const storedLabel = (conflict: ResultConflict) => {
    const { id, stored, submitted } = conflict
    const who = exercisesOf ? writerAtPost(conflict, exercisesOf(id)) : stored.updatedBy
    const result = versionOf(stored, submitted, id)
    return who ? t('results.conflictStored', { result, who }) : t('results.conflictStoredUnnamed', { result })
  }

  return (
    <Dialog fullWidth maxWidth="sm" onClose={onClose} open={conflicts.length > 0}>
      <DialogTitle>{t('results.conflictTitle')}</DialogTitle>
      <DialogContent>
        <DialogContentText sx={{ mb: 2 }}>{t('results.conflictInfo')}</DialogContentText>
        <Stack spacing={2}>
          {conflicts.map((conflict) => (
            <Stack key={conflict.id} spacing={0.5}>
              <Typography
                sx={{
                  fontWeight: 600,
                }}
              >
                {nameOf(conflict.id)}
              </Typography>
              <RadioGroup
                onChange={(_event, value) => onChoose(conflict.id, value === 'mine' ? 'mine' : 'stored')}
                value={choices[conflict.id] ?? 'stored'}
              >
                <FormControlLabel control={<Radio size="small" />} label={storedLabel(conflict)} value="stored" />
                <FormControlLabel
                  control={<Radio size="small" />}
                  label={t('results.conflictMine', {
                    result: versionOf(conflict.submitted, conflict.stored, conflict.id),
                  })}
                  value="mine"
                />
              </RadioGroup>
            </Stack>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('cancel')}</Button>
        <AsyncButton onClick={onResolve} variant="contained">
          {t('results.conflictResolve')}
        </AsyncButton>
      </DialogActions>
    </Dialog>
  )
}
