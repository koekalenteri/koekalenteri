import type { DayKey, DeepPartial, EventClass, Language, OwnClass } from '@/types'
import Add from '@mui/icons-material/Add'
import ArrowDownward from '@mui/icons-material/ArrowDownward'
import ArrowUpward from '@mui/icons-material/ArrowUpward'
import DeleteOutline from '@mui/icons-material/DeleteOutlined'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { eachDay } from '@/lib/day'
import { enteredClassCodes, ownClassErrors } from '@/lib/eventClass'
import AutocompleteMulti from '@/pages/components/AutocompleteMulti'
import { LANGUAGES } from '@/types'
import { addRow, initialRows, removeLooseClass, removeRow, renameRow, setRowDays, swapRows } from './ownClassRows'

/** What the editor reads of the event: its type, its days, its class days and its own classes. */
interface OwnClassesEvent {
  readonly eventType?: string
  readonly startDate: DayKey
  readonly endDate: DayKey
  readonly classes: readonly EventClass[]
  /** As the form holds them, a class still without its code or name included. */
  readonly ownClasses?: readonly DeepPartial<OwnClass>[] | null
}

/** A change of the own classes, and of the class days that go with them; none left is no list. */
interface OwnClassesChange {
  classes: EventClass[]
  ownClasses: OwnClass[] | null
}

type OwnClassErrorKind = ReturnType<typeof ownClassErrors>[number]['kind']

interface Props {
  readonly event: OwnClassesEvent
  readonly disabled?: boolean
  /** The event has entries by its own count, which the class days may not show yet. */
  readonly hasEntries?: boolean
  /**
   * The classes the event's registrations are in, cancelled ones too, which the class days' counts
   * leave out: the save reads every registration (KOE-674).
   */
  readonly enteredClasses?: readonly string[]
  /** Told under the classes: something the save allows but the secretary should know. */
  readonly warning?: string
  readonly onChange: (change: OwnClassesChange) => void
}

const changeOf = (classes: EventClass[], ownClasses: OwnClass[]): OwnClassesChange => ({
  classes,
  ownClasses: ownClasses.length ? ownClasses : null,
})

/**
 * An unofficial trial's own classes (KOE-674): each with its code, its name in Finnish and in English,
 * and its place in the list, which is the order every view shows them in. The first one added takes
 * the trial off the official classes, so their days go, and is not offered while entries hold them; a
 * code changed moves its days, and a class removed takes them along, never another row's
 * (`ownClassRows`). Its days are chosen on its row, except on a trial of one day, where a class gets the
 * day as soon as it has a code. A class entries were made in keeps its code. What the save
 * would refuse shows on the row, read by the save's own rule (`ownClassErrors`).
 */
export default function OwnClassesEditor({ event, disabled, enteredClasses, hasEntries, onChange, warning }: Props) {
  const { t } = useTranslation()
  const titleId = useId()
  const ownClasses = useMemo(
    () => (event.ownClasses ?? []).map(({ code, name }): OwnClass => ({ code: code ?? '', name: { ...name } })),
    [event.ownClasses]
  )
  // The code changes as it is typed, so a row is known by an id of its own, which moves with it.
  const [rows, setRows] = useState(() => initialRows(ownClasses))
  if (rows.length !== ownClasses.length) setRows(initialRows(ownClasses))
  const registered = useMemo(
    () => new Set([...enteredClassCodes(event.classes), ...(enteredClasses ?? [])]),
    [enteredClasses, event.classes]
  )
  const errors = useMemo(
    () =>
      ownClassErrors({ classes: [...event.classes], eventType: event.eventType ?? '', ownClasses }, [...registered]),
    [event.classes, event.eventType, ownClasses, registered]
  )
  const errorsOf = (code: string): OwnClassErrorKind[] => [
    ...new Set(errors.flatMap((error) => ('code' in error && error.code === code ? [error.kind] : []))),
  ]
  // A day of a class the list no longer has, or a class entries were made in that is gone.
  const loose = errors.flatMap((error) =>
    'code' in error && !ownClasses.some(({ code }) => code === error.code) ? [error] : []
  )

  // The first own class takes away the official classes, which entries already hold: the save would
  // refuse it, so it is not offered.
  const addBlocked = !ownClasses.length && (hasEntries || registered.size > 0)

  const state = { classes: [...event.classes], ownClasses, rows }
  const apply = (next: ReturnType<typeof addRow>) => {
    setRows(next.rows)
    onChange(changeOf(next.classes, next.ownClasses))
  }

  const add = () => apply(addRow(state))
  const setCode = (at: number, value: string) => apply(renameRow(state, at, value.toUpperCase(), event))
  const swap = (at: number, other: number) => apply(swapRows(state, at, other))
  const remove = (at: number) => apply(removeRow(state, at, event))

  const setDays = (at: number, days: readonly DayKey[]) => apply(setRowDays(state, at, days))
  const removeLoose = (code: string) => apply(removeLooseClass(state, code, event))
  // A trial of one day gives its classes the day by itself.
  const trialDays = event.startDate === event.endDate ? [] : eachDay(event.startDate, event.endDate)
  const daysOfRow = (at: number) => {
    const code = rows[at]?.dayCode
    return trialDays.filter((day) => event.classes.some((c) => c.class === code && c.date === day))
  }

  const setName = (at: number, language: Language, text: string) => {
    const next = ownClasses.map((item, index) => {
      if (index !== at) return item
      const { [language]: _old, ...name } = item.name
      return { ...item, name: text ? { ...name, [language]: text } : name }
    })
    onChange(changeOf([...event.classes], next))
  }

  const looseErrors = loose.map((error) => (
    <Stack key={`${error.kind}-${error.code}`} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
      <Typography variant="caption" sx={{ color: 'error.main' }}>
        {t(`event.ownClasses.errors.${error.kind}`)}
        {`: ${error.code}`}
      </Typography>
      {error.kind === 'notOwnClass' && (
        <IconButton
          aria-label={t('event.ownClasses.remove', { code: error.code })}
          disabled={disabled || registered.has(error.code)}
          onClick={() => removeLoose(error.code)}
          size="small"
        >
          <DeleteOutline fontSize="small" />
        </IconButton>
      )}
    </Stack>
  ))
  const addButton = (
    <div>
      <Button disabled={disabled || addBlocked} onClick={add} size="small" startIcon={<Add />}>
        {t('event.ownClasses.add')}
      </Button>
    </div>
  )

  // Nothing to explain to a secretary who adds no own classes (KOE-1766): only what adding one would do.
  if (!ownClasses.length) {
    return (
      <Stack spacing={1}>
        {looseErrors}
        {addButton}
        {addBlocked && (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {t('event.ownClasses.entered')}
          </Typography>
        )}
        {!addBlocked && !disabled && event.classes.length > 0 && (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {t('event.ownClasses.removesOfficial')}
          </Typography>
        )}
      </Stack>
    )
  }

  return (
    <Box component="section" aria-labelledby={titleId} sx={{ border: '1px dashed #ddd', borderRadius: 1, p: 1 }}>
      <Stack spacing={1}>
        <Typography id={titleId} variant="subtitle1" component="h3">
          {t('event.ownClasses.title')}
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {t('event.ownClasses.info')}
        </Typography>
        {ownClasses.map((item, at) => {
          const entered = registered.has(item.code)
          // A trial of one day has no day to choose: the class gets it with its code.
          const reasons = errorsOf(item.code).filter(
            (kind) => kind !== 'noClassDay' || !!item.code || trialDays.length > 0
          )
          return (
            <Stack key={rows[at]?.id ?? item.code} spacing={0.5}>
              <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', flexWrap: 'wrap', pt: 1 }}>
                <TextField
                  disabled={disabled || entered}
                  error={reasons.some((kind) => kind === 'badCode' || kind === 'typeName' || kind === 'codeTwice')}
                  label={t('event.ownClasses.code')}
                  onChange={(e) => setCode(at, e.target.value)}
                  size="small"
                  slotProps={{ htmlInput: { maxLength: 10 } }}
                  sx={{ width: 140 }}
                  value={item.code}
                />
                {LANGUAGES.map((language) => (
                  <TextField
                    key={language}
                    disabled={disabled}
                    error={language === 'fi' && reasons.includes('unnamed')}
                    label={t('event.ownClasses.name', { language: t(`language.${language}`) })}
                    onChange={(e) => setName(at, language, e.target.value)}
                    size="small"
                    value={item.name[language] ?? ''}
                  />
                ))}
                <IconButton
                  aria-label={t('event.ownClasses.moveUp', { code: item.code })}
                  disabled={disabled || at === 0}
                  onClick={() => swap(at, at - 1)}
                >
                  <ArrowUpward fontSize="small" />
                </IconButton>
                <IconButton
                  aria-label={t('event.ownClasses.moveDown', { code: item.code })}
                  disabled={disabled || at === ownClasses.length - 1}
                  onClick={() => swap(at, at + 1)}
                >
                  <ArrowDownward fontSize="small" />
                </IconButton>
                <IconButton
                  aria-label={t('event.ownClasses.remove', { code: item.code })}
                  disabled={disabled || entered}
                  onClick={() => remove(at)}
                >
                  <DeleteOutline fontSize="small" />
                </IconButton>
              </Stack>
              {trialDays.length > 0 && (
                <Box sx={{ maxWidth: 600, pt: 0.5 }}>
                  <AutocompleteMulti
                    disabled={disabled || !rows[at]?.dayCode}
                    error={reasons.includes('noClassDay')}
                    getOptionKey={(date) => date}
                    getOptionLabel={(date) => t('dateFormat.wdshort', { date })}
                    label={t('event.ownClasses.days')}
                    onChange={(_e, days) => setDays(at, days)}
                    options={trialDays}
                    size="small"
                    value={daysOfRow(at)}
                  />
                </Box>
              )}
              {reasons.map((kind) => (
                <Typography key={kind} variant="caption" sx={{ color: 'error.main' }}>
                  {t(`event.ownClasses.errors.${kind}`)}
                </Typography>
              ))}
            </Stack>
          )
        })}
        {looseErrors}
        {warning && (
          <Typography variant="caption" sx={{ color: 'warning.dark' }}>
            {warning}
          </Typography>
        )}
        {addButton}
      </Stack>
    </Box>
  )
}
