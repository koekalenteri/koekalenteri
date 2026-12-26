import { FAKES_URL } from '../env.mjs'

interface SentMessage {
  from: string
  template: string
  templateData: Record<string, unknown>
  to: string[]
}

/** The messages the lambdas asked SES to send to `address` so far. */
export const sentTo = async (address: string): Promise<SentMessage[]> => {
  const sent: SentMessage[] = await (await fetch(`${FAKES_URL}/_sent`)).json()
  return sent.filter((message) => message.to.includes(address))
}

/** A settlement as Paytrail lists it, with the rows of its report. */
interface PaytrailSettlement {
  createdAt: string
  id: number
  rows: Record<string, unknown>[]
  settledAt: string
  settlementReference: string | null
}

/** Has Paytrail list these settlements for the merchant, the newest first, and post their reports when asked. */
export const giveSettlements = async (merchantId: string, settlements: PaytrailSettlement[]) => {
  const answer = await fetch(`${FAKES_URL}/_settlements/${merchantId}`, {
    body: JSON.stringify(settlements),
    method: 'PUT',
  })
  if (!answer.ok) throw new Error(`the fake Paytrail took no settlements: ${answer.status}`)
}
