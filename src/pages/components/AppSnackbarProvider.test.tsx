import type { VariantType } from 'notistack'
import Dialog from '@mui/material/Dialog'
import { ThemeProvider } from '@mui/material/styles'
import { act, render, screen, waitForElementToBeRemoved } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { enqueueSnackbar as enqueue, useSnackbar } from 'notistack'
import { useEffect } from 'react'
import theme from '../../assets/Theme'
import AppSnackbarProvider from './AppSnackbarProvider'

const Notice = ({ variant }: { readonly variant: VariantType }) => {
  const { enqueueSnackbar } = useSnackbar()
  useEffect(() => {
    enqueueSnackbar('Saved', { variant })
  }, [enqueueSnackbar, variant])
  return null
}

const renderNotice = (variant: VariantType) =>
  render(
    <ThemeProvider theme={theme}>
      <AppSnackbarProvider autoHideDuration={null}>
        <Notice variant={variant} />
      </AppSnackbarProvider>
    </ThemeProvider>
  )

describe('AppSnackbarProvider', () => {
  it.each(['success', 'info', 'warning', 'error'] as const)(
    'paints the %s variant and its close button in the theme colour',
    async (variant) => {
      renderNotice(variant)

      expect(await screen.findByRole('alert')).toHaveStyle({
        backgroundColor: theme.palette[variant].main,
        color: theme.palette[variant].contrastText,
      })
      // MUI's default rgba(0, 0, 0, 0.54) is all but lost on the darker grounds.
      expect(screen.getByRole('button', { name: 'close' })).toHaveStyle({ color: theme.palette[variant].contrastText })
    }
  )

  it('gives a notice the close button by default', async () => {
    renderNotice('default')

    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'close' })).toBeInTheDocument()
  })

  // An open modal hides the rest of the page from screen readers; `ByRole` finds only what they can reach.
  describe('with a dialog open (KOE-1785)', () => {
    const page = (openDialogs: string[]) => (
      <ThemeProvider theme={theme}>
        <AppSnackbarProvider autoHideDuration={null}>
          <button type="button">Page button</button>
          {openDialogs.map((name) => (
            <Dialog key={name} open slotProps={{ paper: { 'aria-label': name } }}>
              <button type="button">{name} button</button>
            </Dialog>
          ))}
        </AppSnackbarProvider>
      </ThemeProvider>
    )

    it('keeps a notice shown before the dialog opened readable', async () => {
      const { rerender } = render(page([]))
      act(() => void enqueue('Saved'))
      rerender(page(['Move']))

      expect(screen.getByRole('dialog', { name: 'Move' })).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Page button' })).not.toBeInTheDocument()
      expect(await screen.findByRole('alert')).toHaveTextContent('Saved')
    })

    it('shows a notice enqueued over open dialogs readable, also when the topmost closes', async () => {
      const { rerender } = render(page(['Move', 'Confirm']))
      act(() => void enqueue('Refused'))
      expect(await screen.findByRole('alert')).toHaveTextContent('Refused')

      rerender(page(['Move']))
      expect(screen.getByRole('alert')).toHaveTextContent('Refused')
    })

    it('closes a notice from its button and leaves the focus in the dialog', async () => {
      const user = userEvent.setup()
      render(page(['Move']))
      act(() => void enqueue('Refused'))

      await user.click(await screen.findByRole('button', { name: 'close' }))

      await waitForElementToBeRemoved(() => screen.queryByText('Refused'))
      expect(document.activeElement?.closest('.MuiDialog-root')).toBeInTheDocument()
    })
  })
})
