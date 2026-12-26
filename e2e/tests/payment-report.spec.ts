import type { JsonPaymentTransaction, JsonRefundTransaction } from '../../src/types'
import { randomInt } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { registerThroughApi } from '../fixtures/api'
import { signInAs } from '../fixtures/auth'
import { helsinkiDay } from '../fixtures/dates'
import { seedDog, seedEvent, seedOrganizer, seedStaffUser, seedTransaction } from '../fixtures/db'
import { giveSettlements } from '../fixtures/fakes'
import { issue } from '../fixtures/issue'

/** Paytrail's row of a payment or refund, in euros, with a fee of 0.144 €. */
const reported = (transactionId: string, amount: number) => ({
  amount,
  paymentMethodCommission: 0.024,
  paymentMethodFee: 0.12,
  refunditems: [],
  transactionId,
})

test('a club opens its newest settlement, fetches its report from Paytrail and sees the sums', {
  annotation: issue('KOE-1527'),
  tag: '@secretary',
}, async ({ context, page }) => {
  // A Paytrail account of its own, so that no other test's settlements are listed.
  const merchantId = String(randomInt(100_000, 1_000_000_000))
  const organizer = await seedOrganizer({ paytrailMerchantId: merchantId })
  const secretary = await seedStaffUser({ roles: { [organizer.id]: 'secretary' } })
  const event = await seedEvent({
    organizer: { id: organizer.id, name: organizer.name },
    paymentTime: 'confirmation',
  })
  const dog = await seedDog()
  const entry = await registerThroughApi(event, dog, await seedStaffUser())
  const paymentId = await seedTransaction<JsonPaymentTransaction>(entry, {
    amount: 4500,
    provider: 'nordea',
    type: 'payment',
  })
  const refundId = await seedTransaction<JsonRefundTransaction>(entry, {
    amount: 4000,
    handlingCost: 500,
    provider: 'nordea',
    type: 'refund',
    user: secretary.name,
  })
  const id = randomInt(1, 1_000_000_000)
  await giveSettlements(merchantId, [
    {
      createdAt: helsinkiDay(-2),
      id,
      // The last one is a refund made in Paytrail's own panel, which Koekalenteri does not know.
      rows: [reported(paymentId, 45), reported(refundId, -40), reported('made-in-the-panel', -10)],
      settledAt: helsinkiDay(-1),
      settlementReference: 'RF471234',
    },
    {
      createdAt: helsinkiDay(-32),
      id: id + 1,
      rows: [],
      settledAt: helsinkiDay(-31),
      settlementReference: null,
    },
  ])

  await signInAs(context, secretary)
  await page.goto('/admin/payment-report')
  await page.getByRole('button', { exact: true, name: 'Tilitys' }).click()
  await expect(page.getByRole('combobox', { name: 'Tilitys' })).toHaveValue(/^Maksettu .*, viite RF471234$/)
  await page.getByRole('button', { name: 'Hae raportti' }).click()

  const totals = page.getByRole('table', { name: 'Tilityksen summat' })
  // Paytrail posts the report after its answer to the request, so the page's first look may come too early. It
  // looks again only every 5 s, which is also how long an assertion waits unless told otherwise.
  await expect(totals.getByRole('row', { name: /^Maksut \(1\) 45,00/ })).toBeVisible({ timeout: 15_000 })
  await expect(totals.getByRole('row', { name: /^Palautukset \(1\) .40,00/ })).toBeVisible()
  await expect(
    totals.getByRole('row', { name: /^Tapahtumat, joita ei ole Koekalenterissa \(1\) .10,00/ })
  ).toBeVisible()
  await expect(totals.getByRole('row', { name: /^Paytrailin kulut .0,43/ })).toBeVisible()
  await expect(totals.getByRole('row', { name: /^Laskettu tilitys .5,43/ })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Maksuraportti' }).getByRole('cell', { name: dog.name })).toHaveCount(2)
})
