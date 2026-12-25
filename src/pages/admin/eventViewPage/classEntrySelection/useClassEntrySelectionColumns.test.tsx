import type { GridColDef } from '@mui/x-data-grid'
import type React from 'react'
import type { MouseEventHandler, ReactElement, ReactNode } from 'react'
import type { ConfirmedEvent, DayKey, Registration, RegistrationDate, RegistrationGroup } from '@/types'
import CircularProgress from '@mui/material/CircularProgress'
import { DataGrid, useGridApiRef } from '@mui/x-data-grid'
import { renderHook, screen } from '@testing-library/react'
import { isValidElement } from 'react'
import { eventWithStaticDatesAnd3Classes } from '@/__mockData__/events'
import { registrationWithStaticDates } from '@/__mockData__/registrations'
import * as registrationUtils from '@/lib/registration'
import { renderWithUserEvents } from '@/test-utils/utils'
import { useClassEntrySelectionColumns } from './useClassEntrySelectionColumns'

/**
 * The action tests exercise getActions with deliberately minimal rows, where an absent field
 * (e.g. paidAmount) is part of the scenario, so the rows convert at this one named boundary.
 */
const asRegistration = (row: Omit<Partial<Registration>, 'group'> & { group?: Partial<RegistrationGroup> }) =>
  row as Registration

/**
 * The column builder hands back GridActionsCellItem elements and these tests read the props it set
 * on them. `GridActionsCellItemProps` is a union of the button and menu-item shapes, so `onClick`
 * there demands a mouse event and `icon` widens to `ReactNode`; this view names just the props the
 * assertions touch, in the shape the builder actually gives them.
 */
interface ActionProps {
  disabled?: boolean
  icon?: unknown
  label?: ReactNode
  onClick?: MouseEventHandler<HTMLElement>
}

type ActionElement = ReactElement<ActionProps>

/**
 * Every handler the builder attaches ignores the click event, so firing one needs no event to be
 * faked; the guard states that, and the throw keeps a renamed or dropped action from passing as a
 * silent no-op.
 */
const isNoArgHandler = (value: unknown): value is () => void => typeof value === 'function'

/** The icon prop is typed wide enough to hold a component or plain text, so narrow before reading. */
const actionIconType = (action?: ActionElement) =>
  isValidElement(action?.props.icon) ? action.props.icon.type : undefined

const clickAction = (action?: ActionElement) => {
  const onClick: unknown = action?.props.onClick
  if (!isNoArgHandler(onClick)) throw new Error('action has no onClick handler')
  onClick()
}

/** GridColDef is a union and only the actions column member carries getActions; `in` narrows to it. */
const getRowActions = (column: GridColDef<Registration> | undefined, row: Registration): readonly ActionElement[] => {
  if (!column || !('getActions' in column)) throw new Error('Expected an actions column')
  return column.getActions({ columns: [], id: row.id, row })
}

const mockAvailableDates: RegistrationDate[] = [
  { date: eventWithStaticDatesAnd3Classes.startDate, time: 'ap' },
  { date: eventWithStaticDatesAnd3Classes.startDate, time: 'ip' },
  { date: eventWithStaticDatesAnd3Classes.endDate, time: 'ap' },
]

describe('useClassEntrySectionColumns', () => {
  it('should return column definitions', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )

    // Check that the hook returns the expected objects
    expect(result.current).toHaveProperty('entryColumns')
    expect(result.current).toHaveProperty('participantColumns')
    expect(result.current).toHaveProperty('cancelledColumns')

    // Check that the columns have the expected structure
    const { entryColumns, participantColumns, cancelledColumns } = result.current

    // Check entry columns
    expect(entryColumns).toHaveLength(9)
    expect(entryColumns[0].field).toBe('dates')
    expect(entryColumns[1].field).toBe('number')
    expect(entryColumns[2].field).toBe('dog.name')
    expect(entryColumns[3].field).toBe('dog.regNo')
    expect(entryColumns[4].field).toBe('dob.breed')
    expect(entryColumns[5].field).toBe('handler')
    expect(entryColumns[6].field).toBe('lastEmail')
    expect(entryColumns[7].field).toBe('icons')
    expect(entryColumns[8].field).toBe('actions')

    // The participant list carries the recorded result once the dogs have run (KOE-72); the mock
    // event's dates are long past, so the column is there.
    expect(participantColumns.map((col) => col.field)).toEqual([
      'dates',
      'number',
      'dog.name',
      'dog.regNo',
      'dob.breed',
      'handler',
      'lastEmail',
      'result',
      'icons',
      'actions',
    ])

    // Check cancelled columns (should have an extra column for cancel reason)
    expect(cancelledColumns.length).toBeGreaterThan(entryColumns.length)
    const cancelReasonColumn = cancelledColumns.find((col) => col.field === 'cancelReason')
    expect(cancelReasonColumn).toBeDefined()
  })

  it("names each dog's class when the list spans them all", () => {
    // The WT trial's shared reserve list is one list for every class (KOE-912), so the row has to
    // say which class the dog is waiting for a place in.
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, undefined, [], true)
    )

    const { entryColumns } = result.current
    expect(entryColumns.map((col) => col.field)).toEqual([
      'dates',
      'number',
      'class',
      'dog.name',
      'dog.regNo',
      'dob.breed',
      'handler',
      'lastEmail',
      'icons',
      'actions',
    ])

    const classGetter = entryColumns.find((col) => col.field === 'class')?.valueGetter as (
      value: unknown,
      row: Registration
    ) => string
    expect(classGetter(undefined, asRegistration({ class: 'VOI' }))).toBe('VOI')
  })

  it.each([
    ['NOME-A', undefined, 'NOME-A1', 'A1'],
    ['NOME-A SM', undefined, 'NOME-A SM-', 'A-'],
    ['NOME-B', 'ALO' as const, 'ALO1', 'ALO1'],
    ['NOU', undefined, 'NOU0', 'NOU0'],
  ])('shows a %s result as Kennelliitto lists it (KOE-1592)', (eventType, eventClass, stored, shown) => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, { ...eventWithStaticDatesAnd3Classes, eventType })
    )

    const resultGetter = result.current.participantColumns.find((col) => col.field === 'result')?.valueGetter as (
      value: unknown,
      row: Registration
    ) => string
    const row = asRegistration({
      class: eventClass,
      eventResult: { result: stored, updatedAt: new Date(), updatedBy: 'x' },
    })
    expect(resultGetter(undefined, row)).toBe(shown)
  })

  it('should include callback functions in action column when provided', () => {
    const openEditDialogMock = vi.fn()
    const cancelRegistrationMock = vi.fn()
    const refundRegistrationMock = vi.fn()

    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        cancelRegistration: cancelRegistrationMock,
        openEditDialog: openEditDialogMock,
        refundRegistration: refundRegistrationMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')

    // Check that the actions column exists
    expect(actionsColumn).toBeDefined()

    // Mock a row to test the getActions function
    const mockRow = {
      cancelled: false,
      id: 'test-id',
      paidAmount: 5000,
      paidAt: new Date(),
      refundAmount: 0,
    } as Registration

    // Get the actions for the mock row
    const actions = getRowActions(actionsColumn, mockRow)
    expect(actions).toBeDefined()

    // Check that the actions include the edit action
    expect(actions.length).toBeGreaterThan(0)

    // Simulate clicking the edit action
    const editAction = actions.find((action: ActionElement) => action.key === 'edit')
    clickAction(editAction)

    // Check that the openEditDialog callback was called with the correct ID
    expect(openEditDialogMock).toHaveBeenCalledWith('test-id')

    // Simulate clicking the cancel action
    const cancelAction = actions.find((action: ActionElement) => action.key === 'cancel')
    clickAction(cancelAction)

    // Check that the cancelRegistration callback was called with the correct ID
    expect(cancelRegistrationMock).toHaveBeenCalledWith('test-id')
  })

  it('disables cancellation and messaging, but not opening, when event actions are disabled', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        actionsDisabled: true,
      })
    )
    const actionsColumn = result.current.entryColumns.find((column) => column.field === 'actions')
    const actions = getRowActions(
      actionsColumn,
      asRegistration({ cancelled: false, group: { key: 'P' }, id: 'test-id' })
    )

    // Opening is reading, not acting: the entry of a trial that is over stays readable (KOE-1388).
    expect(actions.find((action) => action.key === 'edit')?.props.disabled).toBeUndefined()
    expect(actions.find((action) => action.key === 'cancel')?.props.disabled).toBe(true)
    expect(actions.find((action) => action.key === 'sendMessage')?.props.disabled).toBe(true)
  })

  it('should not include cancel action for cancelled registrations', () => {
    const openEditDialogMock = vi.fn()
    const cancelRegistrationMock = vi.fn()

    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        cancelRegistration: cancelRegistrationMock,
        openEditDialog: openEditDialogMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')

    // Mock a cancelled row
    const mockCancelledRow = {
      cancelled: true,
      id: 'test-cancelled-id',
    } as Registration

    // Get the actions for the cancelled row
    const actions = getRowActions(actionsColumn, mockCancelledRow)
    expect(actions).toBeDefined()

    // Check that there's no cancel action for cancelled registrations
    expect(actions.every((action: ActionElement) => action.key !== 'cancel')).toBe(true)
  })

  it('should include refund action for registrations that can be refunded', () => {
    const refundRegistrationMock = vi.fn()

    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        refundRegistration: refundRegistrationMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')

    // Mock a row that can be refunded
    const mockRefundableRow = {
      id: 'test-refundable-id',
      paidAmount: 5000,
      paidAt: new Date(),
      refundAmount: 0,
    } as Registration

    // Get the actions for the refundable row
    const actions = getRowActions(actionsColumn, mockRefundableRow)
    expect(actions).toBeDefined()

    // Check that there's a refund action
    const refundAction = actions.find((action: ActionElement) => action.key === 'refund')
    expect(refundAction).not.toBeNull()

    // Simulate clicking the refund action
    clickAction(refundAction)

    // Check that the refundRegistration callback was called with the correct ID
    expect(refundRegistrationMock).toHaveBeenCalledWith('test-refundable-id')
  })

  it('should not include refund action when refund amount equals paid amount', () => {
    const refundRegistrationMock = vi.fn()

    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        refundRegistration: refundRegistrationMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')

    // Mock a row that has been fully refunded
    const mockFullyRefundedRow = {
      id: 'test-fully-refunded-id',
      paidAmount: 5000,
      paidAt: new Date(),
      refundAmount: 5000,
    } as Registration

    // Get the actions for the fully refunded row
    const actions = getRowActions(actionsColumn, mockFullyRefundedRow)
    expect(actions).toBeDefined()

    // For a fully refunded registration, the refund action might not be present at all
    // or it might be present but disabled. Let's check both possibilities.
    const refundAction = actions.find((action: ActionElement) => action.key === 'refund')
    if (refundAction) {
      // If present, it should be disabled
      expect(refundAction.props.disabled).toBeTruthy()
    } else {
      // If not present, that's also acceptable
      expect(actions.map((action: ActionElement) => action.key)).not.toContain('refund')
    }
  })

  it('should test valueGetters for various columns', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )

    const { entryColumns } = result.current

    // Test dog.name valueGetter
    const dogNameColumn = entryColumns.find((col) => col.field === 'dog.name')
    expect(dogNameColumn).toBeDefined()
    expect(dogNameColumn?.valueGetter).toBeDefined()

    const mockRow = {
      dog: { name: 'Test Dog' },
    } as Registration

    const dogNameGetter = dogNameColumn?.valueGetter as (value: any, row: Registration) => string
    expect(dogNameGetter(undefined, mockRow)).toBe('Test Dog')

    // Test dog.regNo valueGetter
    const dogRegNoColumn = entryColumns.find((col) => col.field === 'dog.regNo')
    expect(dogRegNoColumn).toBeDefined()
    expect(dogRegNoColumn?.valueGetter).toBeDefined()

    const mockRowWithRegNo = {
      dog: { regNo: 'REG123' },
    } as Registration

    const dogRegNoGetter = dogRegNoColumn?.valueGetter as (value: any, row: Registration) => string
    expect(dogRegNoGetter(undefined, mockRowWithRegNo)).toBe('REG123')

    // Test handler valueGetter
    const handlerColumn = entryColumns.find((col) => col.field === 'handler')
    expect(handlerColumn).toBeDefined()
    expect(handlerColumn?.valueGetter).toBeDefined()

    const mockRowWithHandler = {
      handler: { name: 'Test Handler' },
    } as Registration

    const handlerGetter = handlerColumn?.valueGetter as (value: any, row: Registration) => string
    expect(handlerGetter(undefined, mockRowWithHandler)).toBe('Test Handler')

    // Test lastEmail valueGetter
    const lastEmailColumn = entryColumns.find((col) => col.field === 'lastEmail')
    expect(lastEmailColumn).toBeDefined()
    expect(lastEmailColumn?.valueGetter).toBeDefined()

    const mockRowWithLastEmail = {
      lastEmail: 'test@example.com',
    } as Registration

    const lastEmailGetter = lastEmailColumn?.valueGetter as (value: any, row: Registration) => string
    expect(lastEmailGetter(undefined, mockRowWithLastEmail)).toBe('test@example.com')

    // Test empty lastEmail valueGetter
    const mockRowWithoutLastEmail = {} as Registration
    expect(lastEmailGetter(undefined, mockRowWithoutLastEmail)).toBe('')
  })

  describe('the link to Koiranet (KOE-856)', () => {
    interface RegNoGridProps {
      readonly onCellClick?: () => void
      readonly onRowDoubleClick?: () => void
      readonly regNo: string
    }

    const RegNoGrid = ({ onCellClick, onRowDoubleClick, regNo }: RegNoGridProps) => {
      const { entryColumns } = useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
      const row = { ...registrationWithStaticDates, dog: { ...registrationWithStaticDates.dog, name: 'Koira', regNo } }
      return (
        <DataGrid
          columns={entryColumns.filter((col) => col.field === 'dog.regNo')}
          disableVirtualization
          onCellClick={onCellClick}
          onRowDoubleClick={onRowDoubleClick}
          rows={[row]}
        />
      )
    }

    it("opens the dog's page in a new tab, and only the number itself is a click on the cell", async () => {
      const onCellClick = vi.fn()
      const { user } = renderWithUserEvents(<RegNoGrid regNo="FI10000/20" onCellClick={onCellClick} />)

      const link = screen.getByRole('link', { name: 'dog.openInKoiranet dog' })
      expect(link).toHaveAttribute('href', 'https://jalostus.kennelliitto.fi/frmKoira.aspx?RekNo=FI10000%2F20')
      expect(link).toHaveAttribute('target', '_blank')

      // The cell's click copies the number (useEntryHandlers), so the link's own must not reach it.
      await user.click(link)
      expect(onCellClick).not.toHaveBeenCalled()

      await user.click(screen.getByText('FI10000/20'))
      expect(onCellClick).toHaveBeenCalledTimes(1)
    })

    it('does not open the entry on a double click of the link, as the rest of the row does', async () => {
      const onRowDoubleClick = vi.fn()
      const { user } = renderWithUserEvents(<RegNoGrid regNo="FI10000/20" onRowDoubleClick={onRowDoubleClick} />)

      await user.dblClick(screen.getByRole('link'))
      expect(onRowDoubleClick).not.toHaveBeenCalled()

      await user.dblClick(screen.getByText('FI10000/20'))
      expect(onRowDoubleClick).toHaveBeenCalledTimes(1)
    })

    it('has no link for a dog without a number', () => {
      renderWithUserEvents(<RegNoGrid regNo="" />)

      expect(screen.getByRole('gridcell')).toBeInTheDocument()
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    })
  })

  it('should test the number column rendering', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )

    const { entryColumns } = result.current

    // Find the number column
    const numberColumn = entryColumns.find((col) => col.field === 'number')
    expect(numberColumn).toBeDefined()
    expect(numberColumn?.renderCell).toBeDefined()

    const renderCell = numberColumn?.renderCell as (params: any) => React.ReactNode

    // Test with integer number
    const mockParamsWithNumber = {
      row: { group: { number: 5 } },
    }
    const renderedInteger = renderCell(mockParamsWithNumber)
    expect(renderedInteger).toBe('5')

    // Test with non-integer number
    const mockParamsWithFloat = {
      row: { group: { number: 5.5 } },
    }
    const renderedFloat = renderCell(mockParamsWithFloat)
    // Should return a CircularProgress component
    expect(typeof renderedFloat).toBe('object')

    // Test with no number
    const mockParamsWithoutNumber = {
      row: { group: {} },
    }
    const renderedEmpty = renderCell(mockParamsWithoutNumber)
    expect(renderedEmpty).toBe('')

    // Test with no group
    const mockParamsWithoutGroup = {
      row: {},
    }
    const renderedNoGroup = renderCell(mockParamsWithoutGroup)
    expect(renderedNoGroup).toBe('')
  })

  it('should test the canRefund behavior', () => {
    const refundRegistrationMock = vi.fn()

    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        refundRegistration: refundRegistrationMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')

    // Mock a row that cannot be refunded
    const mockNonRefundableRow = {
      id: 'test-non-refundable-id',
    } as Registration

    // Get the actions for the non-refundable row
    const actions = getRowActions(actionsColumn, mockNonRefundableRow)
    expect(actions).toBeDefined()

    // Check that there's no refund action
    const refundAction = actions.find((action: ActionElement) => action.key === 'refund')
    expect(refundAction).toBeUndefined()
  })

  it('should test the breed column with translation', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )

    const { entryColumns } = result.current

    // Find the breed column
    const breedColumn = entryColumns.find((col) => col.field === 'dob.breed')
    expect(breedColumn).toBeDefined()
    expect(breedColumn?.valueGetter).toBeDefined()

    const breedGetter = breedColumn?.valueGetter as (value: any, row: Registration) => string

    expect(breedGetter(undefined, registrationWithStaticDates)).toBe('110.M defaultValue, ns')

    const regWithoutBreed = {
      ...registrationWithStaticDates,
      dog: { ...registrationWithStaticDates.dog, breedCode: undefined },
    }
    expect(breedGetter(undefined, regWithoutBreed)).toBe('')

    // the abbreviation itself is covered by the breedAbbreviation tests in lib/dog.test.ts
  })

  it('should test the breed column with various breed codes and genders', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )

    const { entryColumns } = result.current
    const breedColumn = entryColumns.find((col) => col.field === 'dob.breed')
    expect(breedColumn).toBeDefined()

    const valueGetter = breedColumn?.valueGetter as (value: any, row: Registration) => string

    // Test with various breed and gender combinations
    const testCases = [
      {
        dog: { breedCode: '110' as const, gender: 'M' as const },
        expected: '110.M defaultValue, ns',
      },
      {
        dog: { breedCode: '110' as const, gender: 'F' as const },
        expected: '110.F defaultValue, ns',
      },
      {
        dog: { breedCode: '333' as const, gender: 'M' as const },
        expected: '333.M defaultValue, ns',
      },
      {
        dog: { breedCode: undefined, gender: 'M' as const },
        expected: '',
      },
      {
        dog: { breedCode: undefined, gender: undefined },
        expected: '',
      },
    ]

    testCases.forEach((testCase) => {
      // Create a proper mock registration with the test case's dog properties
      const mockReg = {
        ...registrationWithStaticDates,
        dog: {
          ...registrationWithStaticDates.dog,
          ...testCase.dog,
        },
      }

      const result = valueGetter(undefined, mockReg)
      expect(result).toBe(testCase.expected)
    })
  })

  it('should have a cancel reason column in cancelled columns', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )

    const { cancelledColumns } = result.current
    const cancelReasonColumn = cancelledColumns.find((col) => col.field === 'cancelReason')

    // Check that the cancel reason column exists
    expect(cancelReasonColumn).toBeDefined()

    // Check that the valueFormatter exists
    expect(cancelReasonColumn?.valueFormatter).toBeDefined()

    // Verify the formatter is a function
    const formatter = cancelReasonColumn?.valueFormatter as (value: string) => string
    expect(typeof formatter).toBe('function')
  })
})

describe('Number column rendering in detail', () => {
  it('should render different number column values correctly', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(
        [{ date: eventWithStaticDatesAnd3Classes.startDate, time: 'ap' }],
        eventWithStaticDatesAnd3Classes
      )
    )

    const { entryColumns } = result.current
    const numberColumn = entryColumns.find((col) => col.field === 'number')
    expect(numberColumn).toBeDefined()

    const renderCell = numberColumn?.renderCell as (params: any) => React.ReactNode

    // Test with various number values
    const testCases = [
      { expected: '1', group: { number: 1 } },
      // The implementation treats 0 as falsy, so it returns an empty string
      { expected: '', group: { number: 0 } },
      { expected: '-1', group: { number: -1 } },
      { expected: 'object', group: { number: 1.5 } }, // Should return CircularProgress
      { expected: '', group: { number: null } },
      { expected: '', group: { number: undefined } },
      { expected: '', group: {} },
      { expected: '' }, // No group
    ]

    testCases.forEach((testCase) => {
      const rendered = renderCell({ row: testCase })
      if (testCase.expected === 'object') {
        expect(typeof rendered).toBe('object')
      } else {
        expect(rendered).toBe(testCase.expected)
      }
    })
  })
})

describe('Action column in detail', () => {
  it('should handle different combinations of actions', () => {
    const openEditDialogMock = vi.fn()
    const cancelRegistrationMock = vi.fn()
    const refundRegistrationMock = vi.fn()

    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        cancelRegistration: cancelRegistrationMock,
        openEditDialog: openEditDialogMock,
        refundRegistration: refundRegistrationMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')
    expect(actionsColumn).toBeDefined()

    // Test with various registration states
    const testCases = [
      // Participant registration (not reserve/cancelled) with payment - paid well over the 123 fee,
      // so the overpaid part is refundable (KOE-1382)
      {
        cancelled: false,
        expectedActions: [
          'moveToGroup',
          'moveToPosition',
          'moveToReserve',
          'refund',
          'edit',
          'cancel',
          'editInternalNotes',
          'sendMessage',
        ],
        // ensure it is treated as a participant (not reserve/cancelled)
        group: { key: 'P' },
        id: 'test-id-1',
        paidAmount: 5000,
        paidAt: new Date(),
        refundAmount: 0,
      },
      // Cancelled registration with payment
      {
        cancelled: true,
        expectedActions: ['moveToReserve', 'refund', 'edit', 'editInternalNotes', 'sendMessage'],
        group: { key: registrationUtils.GROUP_KEY_CANCELLED },
        id: 'test-id-2',
        paidAmount: 5000,
        paidAt: new Date(),
        refundAmount: 0,
      },
      // Fully refunded cancelled registration
      {
        cancelled: true,
        expectedActions: ['moveToReserve', 'edit', 'editInternalNotes', 'sendMessage'],
        group: { key: registrationUtils.GROUP_KEY_CANCELLED },
        id: 'test-id-3',
        paidAmount: 5000,
        paidAt: new Date(),
        refundAmount: 5000,
      },
      // Unpaid reserve registration - the fee can be asked for (KOE-722)
      {
        cancelled: false,
        expectedActions: [
          'moveToParticipants',
          'moveToPosition',
          'edit',
          'cancel',
          'editInternalNotes',
          'sendMessage',
          'requestPayment',
        ],
        group: { key: registrationUtils.GROUP_KEY_RESERVE },
        id: 'test-id-4',
        paidAmount: 0,
        paidAt: undefined,
        refundAmount: 0,
      },
    ]

    testCases.forEach((testCase) => {
      const actions = getRowActions(actionsColumn, asRegistration(testCase))

      expect(actions).toBeDefined()

      // Check that the expected actions are present
      const actionKeys = actions.map((a: ActionElement) => a.key)
      testCase.expectedActions.forEach((expectedAction) => {
        expect(actionKeys).toContain(expectedAction)
      })

      // Check that no unexpected actions are present
      expect(actionKeys).toHaveLength(testCase.expectedActions.length)
    })
  })

  it('should call move callbacks when move actions are clicked', () => {
    const openEditDialogMock = vi.fn()
    const cancelRegistrationMock = vi.fn()
    const refundRegistrationMock = vi.fn()
    const moveToGroupMock = vi.fn()
    const moveToPositionMock = vi.fn()
    const moveToReserveMock = vi.fn()
    const moveToParticipantsMock = vi.fn()
    const sendMessageMock = vi.fn()

    // Force "hasGroups" branch so that "moveToGroup" is included for participants
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        cancelRegistration: cancelRegistrationMock,
        moveToGroup: moveToGroupMock,
        moveToParticipants: moveToParticipantsMock,
        moveToPosition: moveToPositionMock,
        moveToReserve: moveToReserveMock,
        openEditDialog: openEditDialogMock,
        refundRegistration: refundRegistrationMock,
        sendMessage: sendMessageMock,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')
    expect(actionsColumn).toBeDefined()

    const getActions = (row: Registration) => getRowActions(actionsColumn, row)

    const clickByKey = (actions: readonly ActionElement[], key: string) => {
      const action = actions.find((a) => a.key === key)
      expect(action).toBeDefined()
      clickAction(action)
    }

    // participant row
    const participantRow = asRegistration({
      cancelled: false,
      group: { key: 'P' },
      id: 'p-1',
      paidAmount: 5000,
      paidAt: new Date(),
      refundAmount: 0,
    })

    // reserve row
    const reserveRow = asRegistration({
      cancelled: false,
      group: { key: registrationUtils.GROUP_KEY_RESERVE },
      id: 'r-1',
    })

    // cancelled row
    const cancelledRow = asRegistration({
      cancelled: true,
      group: { key: registrationUtils.GROUP_KEY_CANCELLED },
      id: 'c-1',
    })

    const participantActions = getActions(participantRow)
    clickByKey(participantActions, 'moveToGroup')
    expect(moveToGroupMock).toHaveBeenCalledWith('p-1')
    clickByKey(participantActions, 'moveToPosition')
    expect(moveToPositionMock).toHaveBeenCalledWith('p-1')
    clickByKey(participantActions, 'moveToReserve')
    expect(moveToReserveMock).toHaveBeenCalledWith('p-1')

    const reserveActions = getActions(reserveRow)
    clickByKey(reserveActions, 'moveToParticipants')
    expect(moveToParticipantsMock).toHaveBeenCalledWith('r-1')
    clickByKey(reserveActions, 'moveToPosition')
    expect(moveToPositionMock).toHaveBeenCalledWith('r-1')

    const cancelledActions = getActions(cancelledRow)
    clickByKey(cancelledActions, 'moveToReserve')
    expect(moveToReserveMock).toHaveBeenCalledWith('c-1')
  })

  it('should show loading spinner and disable move actions for pending move row', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        pendingMoveId: 'r-1',
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')
    expect(actionsColumn).toBeDefined()

    const reserveRow = asRegistration({
      cancelled: false,
      group: { key: registrationUtils.GROUP_KEY_RESERVE },
      id: 'r-1',
    })

    const reserveActions = getRowActions(actionsColumn, reserveRow)

    const moveToParticipants = reserveActions.find((a) => a.key === 'moveToParticipants')
    const moveToPosition = reserveActions.find((a) => a.key === 'moveToPosition')

    expect(moveToParticipants?.props.disabled).toBe(true)
    expect(moveToPosition?.props.disabled).toBe(true)
    expect(actionIconType(moveToParticipants)).toBe(CircularProgress)
    expect(actionIconType(moveToPosition)).toBe(CircularProgress)
  })

  it('should disable reserve move to position when there are no participants yet', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        canMoveReserveToPosition: false,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')
    expect(actionsColumn).toBeDefined()

    const reserveRow = asRegistration({
      cancelled: false,
      group: { key: registrationUtils.GROUP_KEY_RESERVE },
      id: 'r-1',
    })

    const reserveActions = getRowActions(actionsColumn, reserveRow)
    const moveToPosition = reserveActions.find((a) => a.key === 'moveToPosition')

    expect(moveToPosition?.props.disabled).toBe(true)
    expect(actionIconType(moveToPosition)).not.toBe(CircularProgress)
  })

  it('should disable participant move to position when only current position is valid', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        canMoveToPosition: () => false,
      })
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')
    expect(actionsColumn).toBeDefined()

    const participantRow = asRegistration({
      cancelled: false,
      group: { key: 'P', number: 2 },
      id: 'p-1',
    })

    const participantActions = getRowActions(actionsColumn, participantRow)
    const moveToPosition = participantActions.find((a) => a.key === 'moveToPosition')

    expect(moveToPosition?.props.disabled).toBe(true)
  })

  it('should disable participant move to reserve when event is in picked state', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, { ...eventWithStaticDatesAnd3Classes, state: 'picked' })
    )

    const { entryColumns, cancelledColumns } = result.current
    const entryActionsColumn = entryColumns.find((col) => col.field === 'actions')
    const cancelledActionsColumn = cancelledColumns.find((col) => col.field === 'actions')

    const participantRow = asRegistration({
      cancelled: false,
      group: { key: 'P', number: 2 },
      id: 'p-1',
    })

    const cancelledRow = asRegistration({
      cancelled: true,
      group: { key: registrationUtils.GROUP_KEY_CANCELLED, number: 1 },
      id: 'c-1',
    })

    const participantActions = getRowActions(entryActionsColumn, participantRow)
    const cancelledActions = getRowActions(cancelledActionsColumn, cancelledRow)

    expect(participantActions.find((a) => a.key === 'moveToReserve')?.props.disabled).toBe(true)
    expect(cancelledActions.find((a) => a.key === 'moveToReserve')?.props.disabled).toBe(false)
  })

  it('should disable all movement actions when movement is locked', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        movementDisabled: true,
      })
    )
    const rows = [
      { group: { key: 'P', number: 1 }, id: 'p-1' },
      { group: { key: registrationUtils.GROUP_KEY_RESERVE, number: 1 }, id: 'r-1' },
      { cancelled: true, group: { key: registrationUtils.GROUP_KEY_CANCELLED, number: 1 }, id: 'c-1' },
    ].map((row) => asRegistration(row))
    const columns = [result.current.entryColumns, result.current.entryColumns, result.current.cancelledColumns]

    rows.forEach((row, index) => {
      const actionsColumn = columns[index].find((column) => column.field === 'actions')
      expect(actionsColumn).toBeDefined()
      const movementActions = getRowActions(actionsColumn, row).filter((action) =>
        String(action.key).startsWith('moveTo')
      )

      expect(movementActions.length).toBeGreaterThan(0)
      movementActions.forEach((action) => {
        expect(action.props.disabled).toBe(true)
      })
    })
  })

  it('should handle missing callback functions', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(
        mockAvailableDates,
        eventWithStaticDatesAnd3Classes
        // No callbacks provided
      )
    )

    const { entryColumns } = result.current
    const actionsColumn = entryColumns.find((col) => col.field === 'actions')
    expect(actionsColumn).toBeDefined()

    // Mock a row
    const mockRow = {
      cancelled: false,
      id: 'test-id',
    } as Registration

    // Get the actions for the mock row
    const actions = getRowActions(actionsColumn, mockRow)

    expect(actions).toBeDefined()

    // Check that the edit action exists
    const editAction = actions.find((action: ActionElement) => action.key === 'edit')
    expect(editAction).toBeDefined()

    // Simulate clicking the edit action - should not throw an error
    expect(() => clickAction(editAction)).not.toThrow()

    // Check that there are actions but don't fail on missing callbacks
    expect(actions.length).toBeGreaterThan(0)
  })
})

describe('GroupColors component in dates column', () => {
  it('should render GroupColors component in dates column', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(
        [{ date: eventWithStaticDatesAnd3Classes.startDate, time: 'ap' }],
        eventWithStaticDatesAnd3Classes
      )
    )

    const { entryColumns } = result.current
    const datesColumn = entryColumns.find((col) => col.field === 'dates')
    expect(datesColumn).toBeDefined()
    expect(datesColumn?.renderCell).toBeDefined()

    const renderCell = datesColumn?.renderCell as (params: any) => React.ReactNode

    // Mock a row with dates
    const mockRow = {
      dates: [{ date: eventWithStaticDatesAnd3Classes.startDate, time: 'ap' }],
    }

    // Render the cell
    const renderedCell = renderCell({ row: mockRow })

    // The rendered cell should be a React element
    expect(renderedCell).toBeDefined()
    expect(typeof renderedCell).toBe('object')
  })
})

describe('Cancel reason formatter', () => {
  it('should format predefined cancel reasons', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(
        [{ date: eventWithStaticDatesAnd3Classes.startDate, time: 'ap' }],
        eventWithStaticDatesAnd3Classes
      )
    )

    const { cancelledColumns } = result.current
    const cancelReasonColumn = cancelledColumns.find((col) => col.field === 'cancelReason')
    expect(cancelReasonColumn).toBeDefined()
    expect(cancelReasonColumn?.valueFormatter).toBeDefined()

    const formatter = cancelReasonColumn?.valueFormatter as (value: string) => string

    // Test with predefined reasons
    expect(formatter('dog-heat')).toBe('registration.cancelReason.dog-heat')
    expect(formatter('handler-sick')).toBe('registration.cancelReason.handler-sick')
    expect(formatter('dog-sick')).toBe('registration.cancelReason.dog-sick')
    expect(formatter('gdpr')).toBe('registration.cancelReason.gdpr')

    // Test with custom reason
    const customReason = 'Custom reason'
    expect(formatter(customReason)).toBe(customReason)
  })
})

describe('fee against what was paid', () => {
  // The trial's fee is 123 for everyone (emptyEvent); the row's own group tells whether it is a place.
  const paidRow = (paidAmount: number, overrides: Parameters<typeof asRegistration>[0] = {}) =>
    asRegistration({ id: 'paid-row', paidAmount, paidAt: new Date(), refundAmount: 0, ...overrides })

  it('offers a payment request while part of the fee is still owed (KOE-722)', () => {
    const requestPaymentMock = vi.fn()
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        requestPayment: requestPaymentMock,
      })
    )
    const actionsColumn = result.current.entryColumns.find((col) => col.field === 'actions')

    const owing = getRowActions(actionsColumn, paidRow(100)).find((action) => action.key === 'requestPayment')
    expect(owing).toBeDefined()
    clickAction(owing)
    expect(requestPaymentMock).toHaveBeenCalledWith('paid-row')

    expect(getRowActions(actionsColumn, paidRow(123)).some((action) => action.key === 'requestPayment')).toBe(false)
  })

  // KOE-1589: the payment request has its own window, the week after the trial, so a judged class
  // that closes every other action leaves it open.
  it.each([false, true])('disables the payment request by its own flag (%s), not by the other actions', (disabled) => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, {
        actionsDisabled: true,
        paymentRequestDisabled: disabled,
        requestPayment: vi.fn(),
      })
    )
    const actionsColumn = result.current.entryColumns.find((col) => col.field === 'actions')
    const actions = getRowActions(actionsColumn, paidRow(100))

    expect(actions.find((action) => action.key === 'requestPayment')?.props.disabled).toBe(disabled)
    expect(actions.find((action) => action.key === 'cancel')?.props.disabled).toBe(true)
    expect(actions.find((action) => action.key === 'sendMessage')?.props.disabled).toBe(true)
  })

  // KOE-1526 review: the secretary's row has no transactions, so a stored PENDING cannot tell a payment
  // in progress from one left at Paytrail; the request is offered and PaymentCreate decides when the
  // link is opened. A duplicate waits for its refund.
  it.each([
    ['PENDING', true],
    ['DUPLICATE', false],
  ] as const)('offers a payment request when the stored payment is %s: %s', (paymentStatus, offered) => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, { requestPayment: vi.fn() })
    )
    const actionsColumn = result.current.entryColumns.find((col) => col.field === 'actions')

    const actions = getRowActions(actionsColumn, paidRow(100, { paymentStatus }))
    expect(actions.some((action) => action.key === 'requestPayment')).toBe(offered)
  })

  // KOE-1526: a reserve whose fee went back owes nothing to ask for; lifted into a place it owes it.
  it.each([
    ['a reserve', { key: 'reserve', number: 1 }, false],
    ['a place', { key: 'testing', number: 1 }, true],
  ])('offers a payment request for a fee that went back to %s: %s', (_name, group, offered) => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes, { requestPayment: vi.fn() })
    )
    const actionsColumn = result.current.entryColumns.find((col) => col.field === 'actions')

    const actions = getRowActions(actionsColumn, paidRow(123, { group, refundAmount: 123 }))
    expect(actions.some((action) => action.key === 'requestPayment')).toBe(offered)
  })

  it('does not ask a cancelled entry for anything', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )
    const actionsColumn = result.current.cancelledColumns.find((col) => col.field === 'actions')

    const actions = getRowActions(
      actionsColumn,
      paidRow(100, { cancelled: true, group: { key: 'cancelled', number: 1 } })
    )
    expect(actions.some((action) => action.key === 'requestPayment')).toBe(false)
  })

  it('offers refunding the overpaid part of a participant, even after the trial (KOE-1382)', () => {
    const endedEvent: ConfirmedEvent = { ...eventWithStaticDatesAnd3Classes, endDate: '2020-01-01', state: 'ended' }
    const { result } = renderHook(() => useClassEntrySelectionColumns(mockAvailableDates, endedEvent))
    const actionsColumn = result.current.participantColumns.find((col) => col.field === 'actions')
    const participant = { group: { key: 'testing', number: 1 } }

    expect(getRowActions(actionsColumn, paidRow(130, participant)).some((action) => action.key === 'refund')).toBe(true)
    expect(getRowActions(actionsColumn, paidRow(123, participant)).some((action) => action.key === 'refund')).toBe(
      false
    )
  })

  // KOE-1552: in a trial that is not confirmed the menu offers the ordinary refund to a reserve, the
  // overpaid part of a participant not at all, and asks nobody for a payment.
  it.each([
    ['an overpaid participant', false, { group: { key: 'testing', number: 1 } }],
    ['an overpaid reserve', true, { group: { key: 'reserve', number: 1 } }],
  ])('offers the refund in a cancelled trial to %s: %s', (_name, offered, overrides) => {
    const cancelledEvent = { ...eventWithStaticDatesAnd3Classes, state: 'cancelled' as const }
    const { result } = renderHook(() => useClassEntrySelectionColumns(mockAvailableDates, cancelledEvent))
    const actionsColumn = result.current.participantColumns.find((col) => col.field === 'actions')

    const actions = getRowActions(actionsColumn, paidRow(130, overrides))
    expect(actions.some((action) => action.key === 'refund')).toBe(offered)
    expect(actions.some((action) => action.key === 'requestPayment')).toBe(false)
  })

  it('asks for no payment in a cancelled trial', () => {
    const cancelledEvent = { ...eventWithStaticDatesAnd3Classes, state: 'cancelled' as const }
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, cancelledEvent, { requestPayment: vi.fn() })
    )
    const actionsColumn = result.current.entryColumns.find((col) => col.field === 'actions')

    expect(getRowActions(actionsColumn, paidRow(100)).some((action) => action.key === 'requestPayment')).toBe(false)
  })
})

describe('Edge cases', () => {
  it('should handle empty available dates array', () => {
    const { result } = renderHook(() => useClassEntrySelectionColumns([], eventWithStaticDatesAnd3Classes))

    // Check that the hook returns the expected objects
    expect(result.current).toHaveProperty('entryColumns')
    expect(result.current).toHaveProperty('participantColumns')
    expect(result.current).toHaveProperty('cancelledColumns')

    // The columns should still be defined
    const { entryColumns } = result.current
    expect(entryColumns).toHaveLength(9)
  })
})

/**
 * KOE-1454: the message column names the last message in the language the list is read in. The
 * registration stores what was sent, not a sentence, and the column composes the name with the
 * view's own `t` (the stand-in here echoes keys; `getLastEmailText` is tested in both languages in
 * src/lib/registration.test.ts).
 */
describe('lastEmail column', () => {
  const lastEmailText = (lastEmail: Registration['lastEmail']) => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, eventWithStaticDatesAnd3Classes)
    )
    const column = result.current.entryColumns.find((col) => col.field === 'lastEmail')
    const getter = column?.valueGetter as (value: unknown, row: Registration) => string
    return getter(undefined, { ...registrationWithStaticDates, lastEmail })
  }

  it("composes the name of a recorded message with the view's translations", () => {
    expect(
      lastEmailText({ context: '', groupNumber: 2, sentAt: new Date('2023-01-01T12:00:00Z'), template: 'reserve' })
    ).toBe('emailTemplate.reserve (#2) dateFormat.date date dateFormat.time date')
  })

  it('shows a message recorded as text before KOE-1454 as it was written', () => {
    expect(lastEmailText('Peruutus 1.1.2026 12:00')).toBe('Peruutus 1.1.2026 12:00')
  })

  it('is empty when no message has been sent', () => {
    expect(lastEmailText(undefined)).toBe('')
  })
})

describe('placement column', () => {
  const day: DayKey = '2021-02-10'
  const scored = (id: string, result: string, points: number) =>
    asRegistration({
      class: 'ALO',
      eventResult: { maxPoints: 100, points, result, updatedAt: new Date('2021-02-10T12:00:00Z'), updatedBy: '' },
      eventType: 'NOWT',
      group: { date: day, key: 'ALO-AP', number: 1 },
      id,
    })
  const nowtEvent: ConfirmedEvent = { ...eventWithStaticDatesAnd3Classes, endDate: '2020-01-01', eventType: 'NOWT' }

  it('shows the rank among the awarded dogs, ties sharing one, and nothing for a prize 0', () => {
    const registrations = [
      scored('a', 'ALO1', 90),
      scored('b', 'ALO2', 70),
      scored('c', 'ALO2', 70),
      scored('d', 'ALO0', 40),
    ]
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, nowtEvent, undefined, registrations)
    )
    const column = result.current.participantColumns.find((col) => col.field === 'placement')
    if (typeof column?.valueGetter !== 'function') throw new Error('Expected a placement value getter')
    const { valueGetter } = column

    const { result: apiRef } = renderHook(() => useGridApiRef())

    expect(
      registrations.map((row) => Reflect.apply(valueGetter, undefined, [undefined, row, column, apiRef.current]))
    ).toEqual([1, 2, 2, ''])
  })

  it('has no column for a qualitative event type', () => {
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, { ...nowtEvent, eventType: 'NOU' })
    )

    expect(result.current.participantColumns.some((col) => col.field === 'placement')).toBe(false)
  })

  // KOE-1722: the dog's own class decides, as on the server, not the event's state. Class ALO is
  // picked while the event and class AVO are not, so only the ALO participant stays where it is.
  it("offers the reserve list by the dog's own class, not the event's state", () => {
    vi.useFakeTimers({ now: new Date('2021-02-01T12:00:00Z'), toFake: ['Date'] })
    const mixed: ConfirmedEvent = {
      ...eventWithStaticDatesAnd3Classes,
      classes: eventWithStaticDatesAnd3Classes.classes.map((c) => (c.class === 'ALO' ? { ...c, state: 'picked' } : c)),
      state: 'confirmed',
    }
    const { result } = renderHook(() =>
      useClassEntrySelectionColumns(mockAvailableDates, mixed, { moveToReserve: vi.fn() })
    )
    const actionsColumn = result.current.entryColumns.find((col) => col.field === 'actions')
    const moveToReserve = (eventClass: string) =>
      getRowActions(
        actionsColumn,
        asRegistration({ cancelled: false, class: eventClass, group: { key: 'P' }, id: `p-${eventClass}` })
      ).find((action) => action.key === 'moveToReserve')

    expect(moveToReserve('ALO')?.props.disabled).toBe(true)
    expect(moveToReserve('AVO')?.props.disabled).toBe(false)
    vi.useRealTimers()
  })
})
