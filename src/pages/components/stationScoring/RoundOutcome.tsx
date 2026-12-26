import type { TextFieldProps } from '@mui/material/TextField'
import type { FormatOwner } from '@/lib/event'
import type { ExerciseSlot } from '@/lib/resultTasks'
import type { EliminatingFault, EventStation } from '@/types'
import type { ResultEdit } from './types'
import Checkbox from '@mui/material/Checkbox'
import FormControlLabel from '@mui/material/FormControlLabel'
import ListSubheader from '@mui/material/ListSubheader'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import { useCallback, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { formatTypeOf } from '@/lib/event'
import { outcomeReasonEnabled } from '@/lib/features'
import { scoresAtPosts } from '@/lib/liveFormat'
import {
  canBeStopped,
  eliminatingFaults,
  hasJudgeStop,
  mayWithholdAssessment,
  retirementCauses,
  STOPPED_RESULT_CODE,
  stoppedResultCode,
} from '@/lib/results'
import { endedAtExercise, exercisePostsOf } from '@/lib/resultTasks'
import { withResultCode } from './types'

/**
 * What the control is asking, which narrows with it while the reason list waits on KOE-1299: with only
 * the judge's stop on offer, "hylkäys / keskeytys" would name two things the secretary cannot record.
 *
 * A function rather than three constants because the switch is a module the tests steer.
 */
export const outcomeLabelKeys = () =>
  outcomeReasonEnabled
    ? ({ column: 'results.column.outcome', field: 'results.outcome', notEnded: 'results.outcomeNone' } as const)
    : ({ column: 'results.interruption', field: 'results.interruption', notEnded: 'results.notInterrupted' } as const)

/**
 * Whether the control has anything to ask: the reasons a round ended, where those are switched on, or
 * the judge's stop, where the format has one (`hasJudgeStop`) or the dog's stored result already carries
 * one. NOU has no stop, so with the reasons switched off a taipumuskoe has no outcome to record and no
 * column for it (KOE-1643). A stop stored before that keeps the question, so the secretary can take it
 * away.
 */
export const asksOutcome = (eventType: string | undefined, carriesStop = false): boolean =>
  outcomeReasonEnabled || hasJudgeStop(eventType) || carriesStop

const SCORED = ''
const HANDLER_CHOICE = 'handlerChoice'
const JUDGE_STOPPED = 'judgeStopped'

/** The ways a round of the format ends that are not the judge's stop on the dog's work, which has its own item. */
const retirementsOf = (eventType?: string) => retirementCauses(eventType).filter((cause) => cause !== JUDGE_STOPPED)

/** The column header names a control nothing has been chosen in, so it shrinks to a dash. */
const idleSelectProps = (name: string): TextFieldProps['slotProps'] => ({
  // A screen reader still gets the name the visible label would have given.
  htmlInput: { 'aria-label': name },
  select: {
    displayEmpty: true,
    MenuProps: { slotProps: { paper: { sx: { minWidth: 240 } } } },
    renderValue: () => '–',
  },
})

/**
 * How the control looks in a table cell: as wide as its fields, so a long label wraps instead of widening
 * the column, and until something is chosen only a dash under the column header, which names it. The
 * certificate's control beside it looks the same.
 */
export const cellLayout = (inline: boolean, outcome: string, name: string) => {
  const idle = inline && outcome === SCORED

  return {
    // The label stands on the field's top edge: without room above, the row above or the header cuts it.
    cellSx: inline && !idle ? { pt: 0.75, width: 190 } : undefined,
    fieldSx: idle ? { minWidth: 0, width: 72 } : { minWidth: 190 },
    label: idle ? undefined : name,
    slotProps: idle ? idleSelectProps(name) : undefined,
  }
}

interface Props {
  readonly value: ResultEdit
  readonly disabled?: boolean
  /**
   * The trial, whose format (`formatTypeOf`) says which rules' hylkäävät virheet to offer. They are not
   * the same list for every event type.
   */
  readonly event?: FormatOwner
  /** The day's posts, which name the places on offer. */
  readonly stations: EventStation[]
  /** Set in a post's own view: the round can only have ended at the post being scored. */
  readonly stationId?: string
  /**
   * Where a round scored by exercise may have ended (KOE-1665): the exercises of the dog's running order,
   * those at the post on view where there is one. A post may come more than once, so the place is an
   * exercise, stored with its post. Absent for the formats that are not scored by exercise.
   */
  readonly places?: readonly Place[]
  /** The stored result carries a judge's stop, which stays clearable where the format has none. */
  readonly carriesStop?: boolean
  readonly onChange: (edit: ResultEdit) => void
  /**
   * A table cell: a round that was simply scored is the rule and an outcome the exception, so until one
   * is picked the control is a narrow dash under its column header rather than a field of its own.
   */
  readonly inline?: boolean
}

/** An exercise of the dog's running order and the post it is done at. */
type Place = Pick<ExerciseSlot, 'exercise' | 'stationId'>

const outcomeOf = (edit: ResultEdit) => edit.elimination?.fault ?? edit.retirement?.cause ?? SCORED
const stationOf = (edit: ResultEdit) => edit.elimination?.stationId ?? edit.retirement?.stationId ?? ''

/** The edit without how the round ended, the one thing this control writes: all else in it stays as it is. */
const withoutOutcome = ({ elimination: _elimination, retirement: _retirement, ...rest }: ResultEdit): ResultEdit => rest

/**
 * How the round ended, where that is something other than being scored.
 *
 * Elimination and withdrawal sit in one control because they answer the same question, that the dog did
 * not finish, even though the rules treat them differently: in a working test an elimination is the
 * nought (§5.4.1), while a handler's own withdrawal is a dash if the judge holds the dog could still have
 * placed.
 *
 * While `outcomeReasonEnabled` is off, a round scored at posts (NOWT) offers the retirements and the
 * judge's stop (KOE-1669), and the other formats the judge's stop alone (KOE-1300); the hylkäävät virheet
 * wait on KOE-1299 rather than being rebuilt then.
 */
export const RoundOutcome = ({
  value,
  disabled,
  event,
  stations,
  stationId,
  places,
  carriesStop = false,
  inline = false,
  onChange,
}: Props) => {
  const { t } = useTranslation()
  const eventType = event && formatTypeOf(event)
  const labels = outcomeLabelKeys()
  const outcome = outcomeOf(value)
  // A post's own view already knows where it happened; the whole-round view has to ask.
  const where = stationId ?? stationOf(value)
  // Where the round is scored by exercise, the place is an exercise: the only one on view, or the one the
  // stored outcome names, a stop stored with its post alone read as the last exercise there.
  const fixedPlace = stationId && places?.length === 1 ? places[0] : undefined
  const namedExercise = places
    ? endedAtExercise(value.retirement ?? value.elimination, exercisePostsOf(places))
    : undefined
  const place = fixedPlace ?? places?.find((item) => item.exercise === namedExercise)
  // Where the outcome is stored: the exercise where the round is scored by exercise, which like a score
  // stays with its number whatever the posts become (KOE-1665), the post for a type judged as a whole,
  // or nowhere ("Ei tiedossa").
  const at = useMemo(() => {
    if (places) return place ? { exercise: place.exercise } : {}
    return where ? { stationId: where } : {}
  }, [place, places, where])
  // A qualitative type collects its result rather than deriving one, so a stop fills its code in here:
  // the secretary records the stop, not the stop and then the code it is published as. Nothing is
  // filled in for a post-scored round, where the code is derived from the scores.
  const collectsResult = Boolean(eventType) && !scoresAtPosts(eventType)
  // A prize already entered cannot take a stop beside it (`canBeStopped`): a `1` with "Kesk." under it
  // would say two things at once, which is what Minsu found the screen allowing. Picking the nought, or
  // clearing the result, opens the choice again, and picking a prize over a recorded stop takes the
  // stop away (`withResultCode`), so the control is never greyed out while showing one.
  const stopLocked = collectsResult && !canBeStopped(eventType, value.resultCode)
  const offersStop = hasJudgeStop(eventType) || carriesStop
  // Why the round ended, where that is asked at all: each format's own hylkäävät virheet, where they are
  // switched on, then the retirements that are not the judge's stop. A round scored at posts asks for
  // those in any case, since its result is derived from them (KOE-1669). Built as a list so the one
  // question that is always asked reads as one item in the menu rather than as a gate around every line.
  const retirements =
    outcomeReasonEnabled || scoresAtPosts(eventType)
      ? retirementsOf(eventType).map((cause) => (
          <MenuItem key={cause} value={cause}>
            {t(`results.retirement.${cause}`)}
          </MenuItem>
        ))
      : []
  const reasons = outcomeReasonEnabled
    ? [
        <ListSubheader key="eliminated">{t('results.outcomeEliminated')}</ListSubheader>,
        ...eliminatingFaults(eventType).map((fault) => (
          <MenuItem key={fault} value={fault}>
            {t(`results.eliminatingFaults.${fault}`)}
          </MenuItem>
        )),
        <ListSubheader key="retired">{t('results.outcomeRetired')}</ListSubheader>,
        ...retirements,
      ]
    : retirements

  const layout = cellLayout(inline, outcome, t(labels.field))

  const handleOutcome = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value

      // Everything but the outcome survives the choice: a dog eliminated at the last post keeps what it
      // earned at the first, a qualitative type its entered result and its judge (KOE-1706), and switching
      // back should not have quietly thrown any of that away.
      const kept = withoutOutcome(value)

      if (next === SCORED) return onChange(kept)
      if (next === JUDGE_STOPPED) {
        const stopped: ResultEdit = { ...kept, retirement: { cause: 'judgeStopped', ...at } }
        // A dash already entered in NOME-A stays: it says the laatuarvostelu was withheld (KOE-1692).
        return onChange(
          collectsResult ? withResultCode(stopped, eventType, kept.resultCode ?? STOPPED_RESULT_CODE) : stopped
        )
      }
      const cause = retirementsOf(eventType).find((item) => item === next)
      if (cause) return onChange({ retirement: { cause, ...at }, ...kept })

      return onChange({ elimination: { fault: next as EliminatingFault, ...at }, ...kept })
    },
    [at, collectsResult, eventType, onChange, value]
  )

  const handleWhere = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const picked = places?.find((item) => String(item.exercise) === event.target.value)
      const placed = picked ? { exercise: picked.exercise } : {}

      if (value.elimination) {
        const { exercise: _exercise, stationId: _stationId, ...elimination } = value.elimination
        return onChange({ ...value, elimination: { ...elimination, ...placed } })
      }
      if (value.retirement) {
        const { exercise: _exercise, stationId: _stationId, ...retirement } = value.retirement
        return onChange({ ...value, retirement: { ...retirement, ...placed } })
      }
    },
    [onChange, places, value]
  )

  const handleContention = useCallback(
    (_event: React.ChangeEvent<HTMLInputElement>, checked: boolean) =>
      onChange({
        ...withoutOutcome(value),
        retirement: { cause: 'handlerChoice', couldStillHavePlaced: checked, ...at },
      }),
    [at, onChange, value]
  )

  const handleWithheld = useCallback(
    (_event: React.ChangeEvent<HTMLInputElement>, assessmentWithheld: boolean) =>
      onChange(withResultCode(value, eventType, stoppedResultCode(eventType, { assessmentWithheld }))),
    [eventType, onChange, value]
  )

  if (!asksOutcome(eventType, carriesStop)) return null

  return (
    <Stack spacing={0.5} sx={layout.cellSx}>
      {/* With the stop the only thing on offer, a locked stop is a locked control; with the reasons of
          KOE-1299 beside it, only the stop's own line goes grey. */}
      <TextField
        disabled={disabled || (stopLocked && reasons.length === 0)}
        label={layout.label}
        onChange={handleOutcome}
        select
        size="small"
        slotProps={layout.slotProps}
        sx={layout.fieldSx}
        value={outcome}
      >
        {/* Completing the round is the default, so this reads as the absence of a note rather than an
            outcome of its own — but it stays selectable, since an outcome entered by mistake has to be
            undoable. */}
        <MenuItem value={SCORED}>{t(labels.notEnded)}</MenuItem>
        {reasons}
        {offersStop && (
          <MenuItem disabled={stopLocked} value={JUDGE_STOPPED}>
            {t('results.retirement.judgeStopped')}
          </MenuItem>
        )}
      </TextField>

      {/* A round ends somewhere, and which post is worth keeping rather than losing. */}
      {outcome !== SCORED && places && places.length > 0 && !fixedPlace && (
        <TextField
          disabled={disabled}
          label={t('results.outcomeAt')}
          onChange={handleWhere}
          select
          size="small"
          sx={{ minWidth: 190 }}
          value={place ? String(place.exercise) : ''}
        >
          <MenuItem value="">{t('results.outcomeAtUnknown')}</MenuItem>
          {places.map((item) => (
            <MenuItem key={item.exercise} value={String(item.exercise)}>
              {t('results.outcomeAtExercise', {
                exercise: item.exercise,
                number: stations.find((station) => station.id === item.stationId)?.number ?? '',
              })}
            </MenuItem>
          ))}
        </TextField>
      )}

      {/* §5.4.1 asks this only of a handler's own withdrawal; an injured or ill dog always takes the dash. */}
      {outcome === HANDLER_CHOICE && (
        <FormControlLabel
          control={
            <Checkbox
              checked={Boolean(value.retirement?.couldStillHavePlaced)}
              disabled={disabled}
              onChange={handleContention}
              size="small"
            />
          }
          label={t('results.couldStillHavePlaced')}
        />
      )}

      {/* NOME-A §3.4: a stop with the laatuarvostelu withheld is the dash, any other the nought (KOE-1692). */}
      {outcome === JUDGE_STOPPED && mayWithholdAssessment(eventType) && (
        <FormControlLabel
          control={
            <Checkbox
              checked={Boolean(value.retirement?.assessmentWithheld)}
              disabled={disabled}
              onChange={handleWithheld}
              size="small"
            />
          }
          label={t('results.assessmentWithheld')}
        />
      )}
    </Stack>
  )
}
