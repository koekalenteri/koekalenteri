import { ThemeProvider } from '@mui/material/styles'
import { page, userEvent } from 'vitest/browser'
import { render } from 'vitest-browser-react'
import theme from '../../assets/Theme'
import StyledDataGrid from './StyledDataGrid'

// The page size is worked out from the measured height, so only a real browser can test it.
const columns = [{ field: 'name', headerName: 'Nimi' }]
const manyRows = Array.from({ length: 250 }, (_, id) => ({ id, name: `Koe ${id + 1}` }))

const Grid = ({ height, rows = manyRows }: { readonly height: number; readonly rows?: typeof manyRows }) => (
  <ThemeProvider theme={theme}>
    <div style={{ display: 'flex', flexDirection: 'column', height, width: 600 }}>
      <StyledDataGrid autoPageSize columns={columns} rows={rows} />
    </div>
  </ThemeProvider>
)

const renderAt = async (height: number, rows?: typeof manyRows) => {
  await page.viewport(800, height)
  return render(<Grid height={height} rows={rows} />)
}

const shownRows = (range: string) => page.getByText(range, { exact: true })
const nextPage = page.getByRole('button', { name: 'Go to next page' })
const previousPage = page.getByRole('button', { name: 'Go to previous page' })

describe('StyledDataGrid with autoPageSize', () => {
  it.each([
    // Not even one row fits; a page still holds one
    { height: 110, range: '1–1 of 250' },
    { height: 900, range: '1–28 of 250' },
    { height: 2300, range: '1–78 of 250' },
    // The free version of the grid throws on a page of over 100 rows (KOE-1787)
    { height: 3200, range: '1–100 of 250' },
    { height: 5000, range: '1–100 of 250' },
  ])('shows $range in a window of $height px', async ({ height, range }) => {
    await renderAt(height)

    await expect.element(shownRows(range)).toBeVisible()
  })

  it('follows the height over the limit and back', async () => {
    const screen = await renderAt(900)
    await expect.element(shownRows('1–28 of 250')).toBeVisible()

    await screen.rerender(<Grid height={3200} />)
    await expect.element(shownRows('1–100 of 250')).toBeVisible()

    await screen.rerender(<Grid height={900} />)
    await expect.element(shownRows('1–28 of 250')).toBeVisible()
    expect(previousPage.element()).toHaveProperty('disabled', true)
  })

  it('pages through the rows in a window taller than a page', async () => {
    await renderAt(3200)

    await userEvent.click(nextPage)
    await expect.element(shownRows('101–200 of 250')).toBeVisible()
    await expect.element(page.getByText('Koe 101', { exact: true })).toBeVisible()
    await userEvent.click(nextPage)
    await expect.element(shownRows('201–250 of 250')).toBeVisible()
    await expect.element(nextPage).toBeDisabled()
    expect(previousPage.element()).toHaveProperty('disabled', false)
  })

  it('keeps to the last page when a taller window leaves fewer pages', async () => {
    const screen = await renderAt(900)
    for (const range of ['29–56 of 250', '57–84 of 250', '85–112 of 250']) {
      await userEvent.click(nextPage)
      await expect.element(shownRows(range)).toBeVisible()
    }

    await screen.rerender(<Grid height={3200} />)

    await expect.element(shownRows('201–250 of 250')).toBeVisible()
    expect(nextPage.element()).toHaveProperty('disabled', true)
  })

  it('shows a short list in a window taller than a page', async () => {
    await renderAt(3200, manyRows.slice(0, 5))

    await expect.element(shownRows('1–5 of 5')).toBeVisible()
    await expect.element(page.getByText('Koe 5', { exact: true })).toBeVisible()
    expect(nextPage.element()).toHaveProperty('disabled', true)
  })
})
