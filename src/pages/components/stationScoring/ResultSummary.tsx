import type { FormatOwner } from '@/lib/event'
import type { ExerciseSlot } from '@/lib/resultTasks'
import type { EventResult, ResultMark } from '@/types'
import type { ResultEdit } from './types'
import MenuItem from '@mui/material/MenuItem'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useTranslation } from 'react-i18next'
import { formatTypeOf } from '@/lib/event'
import { scoresAtPosts } from '@/lib/liveFormat'
import {
  availableResultCodes,
  deriveNowtResult,
  formatShownResult,
  nowtTotals,
  resultMarks,
  shownEventResult,
} from '@/lib/results'
import { toScoredTasks } from '@/lib/resultTasks'
import { withResultCode } from './types'

interface Props {
  readonly round?: ExerciseSlot[]
  readonly edit: ResultEdit
  readonly stored?: EventResult
  /** The trial, whose format (`formatTypeOf`) decides the codes on offer and how a result is spelled. */
  readonly event: FormatOwner
  readonly eventClass?: string
  readonly disabled?: boolean
  /** The rank among the class's awarded dogs that day. Withheld by the caller while the row is unsaved. */
  readonly placement?: number
  readonly onChange: (edit: ResultEdit) => void
}

/**
 * The prize as it stands, recomputed from what is on screen.
 *
 * Derived with the same module the server uses on save, so the number the secretary sees while typing
 * is the one that gets stored. A post's own view passes no round, because the prize depends on posts it
 * cannot see and a partial figure there would be worse than none.
 */
export const ResultSummary = ({ round, edit, stored, event, eventClass, disabled, onChange, placement }: Props) => {
  const { t } = useTranslation()
  const eventType = formatTypeOf(event)
  // What rides beside the result once it is published, shown here so the secretary reads the line the
  // public will read rather than only the choice they made in the outcome control (KOE-1300).
  const marks = <ResultMarks marks={resultMarks(edit)} />

  // Every result here reads as Kennelliitto spells it, `A1` for NOME-A, not as it is stored (KOE-1592).
  // A qualitative type has nothing to derive a result from — the judge's decision is the result — so
  // for it this column collects the result rather than displays one. The codes on offer are the type's
  // own: a pass/fail test awards 1 or 0 and no dash, there being nothing to place against.
  if (!scoresAtPosts(eventType)) {
    const codes = availableResultCodes(eventType)

    return (
      <>
        <TextField
          disabled={disabled}
          label={t('results.column.result')}
          onChange={(change) =>
            onChange(
              withResultCode(
                edit,
                eventType,
                codes.find((code) => code === change.target.value)
              )
            )
          }
          select
          size="small"
          sx={{ minWidth: 110 }}
          value={edit.resultCode ?? ''}
        >
          <MenuItem value="">{t('results.resultNone')}</MenuItem>
          {codes.map((code) => (
            <MenuItem key={code} value={code}>
              {formatShownResult(code, eventType, eventClass)}
            </MenuItem>
          ))}
        </TextField>
        {marks}
      </>
    )
  }

  if (!round) {
    return (
      <>
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
          }}
        >
          {shownEventResult(stored?.result, eventType, eventClass) ?? ''}
        </Typography>
        {marks}
      </>
    )
  }

  const scored = toScoredTasks(round, edit.tasks)
  const code = deriveNowtResult({ elimination: edit.elimination, retirement: edit.retirement, tasks: scored })
  const { points, maxPoints } = nowtTotals(scored)

  return (
    <>
      <Typography
        variant="body2"
        sx={{
          fontWeight: 600,
        }}
      >
        {code ? formatShownResult(code, eventType, eventClass) : '–'}
      </Typography>
      {marks}
      {placement !== undefined && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
          {t('results.placement', { placement })}
        </Typography>
      )}
      {/* A round that ended early shows what it earned too, as it is stored and sent (KOE-1669). */}
      <Typography
        variant="caption"
        sx={{
          color: 'text.secondary',
        }}
      >
        {t('results.runningTotal', { maxPoints, points })}
      </Typography>
    </>
  )
}

/** The marks published beside the result — Koiranet's "Lisämerkinnät", and nothing at all when empty. */
const ResultMarks = ({ marks }: { readonly marks: ResultMark[] }) => {
  const { t } = useTranslation()
  if (!marks.length) return null

  return (
    <Typography
      variant="caption"
      sx={{
        color: 'text.secondary',
        display: 'block',
      }}
    >
      {marks.map((mark) => t(`results.marks.${mark}`)).join(' ')}
    </Typography>
  )
}
