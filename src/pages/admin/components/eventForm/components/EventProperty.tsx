import type { AutocompleteFreeSoloValueMapping, AutocompleteProps } from '@mui/material'
import type { AutocompleteInputChangeReason, AutocompleteRenderInputParams } from '@mui/material/Autocomplete'
import type { ReactNode, SyntheticEvent } from 'react'
import type { DogEvent } from '@/types'
import type { FieldRequirements, PartialEvent } from '../types'
import HelpOutlined from '@mui/icons-material/HelpOutlined'
import Autocomplete from '@mui/material/Autocomplete'
import IconButton from '@mui/material/IconButton'
import TextField from '@mui/material/TextField'
import { Box } from '@mui/system'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import useDebouncedCallback from '@/hooks/useDebouncedCallback'
import { validateEventField } from '../validation'

type Property = keyof Omit<
  PartialEvent,
  | 'id'
  | 'createdAt'
  | 'createdBy'
  | 'deletedAt'
  | 'deletedBy'
  | 'modifiedAt'
  | 'modifiedBy'
  | 'headquarters'
  | 'invitationAttachment'
>

type EventPropertyProps<P extends Property, freeSolo extends boolean> = Omit<
  AutocompleteProps<PartialEvent[P], false, false, freeSolo>,
  'id' | 'renderInput' | 'onChange' | 'value'
> & {
  id: P
  event: PartialEvent
  fields?: FieldRequirements
  onChange?: (props: Partial<DogEvent>) => void
  helpClick?: React.MouseEventHandler<HTMLButtonElement>
  validateInput?: (value: string) => string
  mapValue?: (value?: any) => PartialEvent[P]
  endAdornment?: ReactNode
  /**
   * Guidance shown under the field in place of the validation message: what to do before this field
   * can be filled is more use than "required" (KOE-1473). The field still shows as in error.
   */
  helperText?: string
}

const getInputInitValue = <P extends Property, freeSolo extends boolean>(
  prop: string | PartialEvent[P] | null,
  getOptionLabel?: EventPropertyProps<P, freeSolo>['getOptionLabel']
) => {
  if (prop === null) {
    return ''
  }
  if (typeof prop === 'string') {
    return prop
  }
  if (getOptionLabel) {
    return getOptionLabel(prop)
  }
  if (typeof prop === 'number') {
    return `${prop}`
  }
  return ''
}

const EventProperty = <P extends Property, freeSolo extends boolean>(props: EventPropertyProps<P, freeSolo>) => {
  const { t } = useTranslation()
  const {
    id,
    event,
    fields,
    helpClick,
    helperText: guidance,
    endAdornment,
    onChange,
    validateInput,
    mapValue,
    options,
    ...acProps
  } = props
  const value = event[id]
  const fixedValue = value ?? null
  const [inputValue, setInputValue] = useState(getInputInitValue(fixedValue, props.getOptionLabel))
  const isRequired = fields?.required[id] ?? false
  const error = (isRequired || fixedValue) && validateEventField(event, id, true)
  const helperText: string = guidance ?? (error ? t(`validation.event.${error.key}`, error.opts) : '')

  useEffect(() => {
    setInputValue(getInputInitValue(fixedValue, props.getOptionLabel))
  }, [fixedValue, props.getOptionLabel])

  const handleChange = useCallback(
    (
      _e: SyntheticEvent<Element, globalThis.Event>,
      value: PartialEvent[P] | AutocompleteFreeSoloValueMapping<freeSolo> | null
    ) => {
      if (!options.length) {
        return
      }
      const valueOrUndef = value ?? undefined
      const mappedValueOrUndef = valueOrUndef && mapValue ? mapValue(valueOrUndef) : valueOrUndef
      onChange?.({ [id]: mappedValueOrUndef })
    },
    [id, mapValue, onChange, options.length]
  )

  const debouncedOnChange = useDebouncedCallback(
    (value: string) => {
      if (!props.freeSolo) {
        return
      }
      onChange?.({ [id]: value === '' ? undefined : value })
    },
    100,
    { flushOnBlur: true }
  )

  const handleInputChange = useCallback(
    (_e: SyntheticEvent<Element, globalThis.Event>, value: string, reason: AutocompleteInputChangeReason) => {
      if (reason === 'reset' && value === '') return
      const validated = validateInput?.(value) ?? value
      if (inputValue !== validated) {
        setInputValue(validated)
        debouncedOnChange(validated)
      }
    },
    [debouncedOnChange, inputValue, validateInput]
  )

  const renderInput = useCallback(
    (params: AutocompleteRenderInputParams) => (
      <Box sx={{ display: 'flex', flex: '0 0 auto', position: 'relative' }}>
        <TextField
          {...params}
          label={t(`event.${id}`, '')}
          required={isRequired}
          error={!!error}
          helperText={helperText}
          slotProps={{
            ...params.slotProps,
            input: {
              ...params.slotProps.input,
              endAdornment: (
                <>
                  {endAdornment}
                  {params.slotProps.input.endAdornment}
                </>
              ),
            },
          }}
        />
        <IconButton onClick={helpClick} sx={{ display: helpClick ? 'flex' : 'none', margin: 'auto' }}>
          <HelpOutlined />
        </IconButton>
      </Box>
    ),
    [endAdornment, error, helpClick, helperText, id, isRequired, t]
  )

  return (
    <Autocomplete
      id={id}
      {...acProps}
      options={options}
      value={fixedValue}
      inputValue={inputValue}
      renderInput={renderInput}
      onChange={handleChange}
      onInputChange={handleInputChange}
    />
  )
}

EventProperty.displayName = 'EventProperty'

export default EventProperty
