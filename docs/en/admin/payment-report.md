---
title: Payment report
audience: admin
order: 45
covers:
  - src/pages/admin/PaymentReportPage.tsx
  - src/pages/admin/EventPaymentReportPage.tsx
  - src/pages/admin/paymentReportPage/**
  - src/lib/paymentReport.ts
  - src/lambda/lib/payments/paymentReport.ts
  - src/lambda/GetPaymentReportFunction/**
  - src/lambda/GetEventPaymentReportFunction/**
  - src/lib/settlement.ts
  - src/lambda/lib/payments/settlement.ts
  - src/lambda/GetSettlementsFunction/**
  - src/lambda/GetSettlementReportFunction/**
  - src/lambda/RequestSettlementReportFunction/**
sourceHash: e4e7c5
---

The payment report gathers one month's payments and refunds of the club's trials. With it the trial
secretary or the treasurer can compare Koekalenteri with Paytrail's monthly report and write the
vouchers for the club's bookkeeping. The same report can be had of one Paytrail settlement, to compare with
the bank statement, and of one trial. They are described at the end of the page.

## Opening the report

The report is in the admin menu under **{t:paymentReport.title}**, and everyone with a role in the club
sees it. With several clubs, choose one under *{t:organization}*; an only club is chosen already.
Above the club you choose whether the report covers a month (**{t:paymentReport.scope.month}**) or one
settlement (**{t:paymentReport.scope.settlement}**). It starts with the month, and
*{t:paymentReport.month}* at the previous one. The current month can be chosen too, but its
report is still filling up. A month still to come cannot be chosen.

!shot[PaymentReportPage/payment-report] A club's payment report for one month

## What is in the report

A payment or a refund is in the report of the month its money moved in, in Finnish time, not the month
of the trial. When the fee of an August trial is refunded in November, the refund is in November's
report.

- A refund in progress is not in the report. It comes to the report of the month it completes.
- A refund made directly in Paytrail's merchant panel is not in the report or its totals, because
  Koekalenteri is not told of it. Take it into account if the sums differ from Paytrail's report.
- A payment charged twice is included, and its kind is *{t:paymentReport.kind.duplicate}*.
- A payment that failed or was left unfinished is not included, because no money moved.
- The report belongs to the club that organizes the trial now. If the organizer was changed after the
  payment, the payment is in the new organizer's report.
- If the report tells of payments or refunds whose event is not found, Koekalenteri no longer has the
  trial's details. The organizer cannot be determined, so every club sees the same note. If the sums
  differ from Paytrail's report, check there whether the missing payment or refund is yours. If
  only the entry is missing, the payment or refund is in the report and its totals, and its row says
  *{t:paymentReport.registrationMissing}*, also in place of the entry's current payer.

The month's totals are above the table:

| Line | What it says |
| --- | --- |
| *{t:paymentReport.totals.payments}* | the number and the sum of the payments |
| *{t:paymentReport.totals.refunds}* | the number and the sum of the refunds, with a minus sign |
| *{t:paymentReport.totals.net}* | the payments less the refunds |
| *{t:paymentReport.totals.handlingCost}* | the handling fees the club kept from the refunds |

The handling fees have a line of their own because they are no transaction of their own: the money came
in with the payment. Paytrail's own fees are in none of the sums: Paytrail deducts them from what it
pays out.

The report of one settlement can be fetched from Paytrail, as told at the end of the page. Once it has been
fetched, the month's report tells three things more on the rows of its payments and refunds:

- *{t:paymentReport.columns.settlement}* says which settlement the money was in. A settlement is known by its
  day of payment and its reference. If the report was fetched before Paytrail gave the day of payment, the row
  has the day the settlement was created, and fetching the report again updates it. If the same payment is in
  two settlements, the row has the one whose report was fetched first.
- *{t:paymentReport.columns.fee}* is the fee Paytrail has reported for the transaction. It is empty if the
  report did not give it. The page rounds the fee to a cent, and the Excel file does not round it.
- *{t:paymentReport.columns.reportedPayer}* is the payer's name, if Paytrail has given it.

On other rows these are empty. The exception is a refund whose own settlement report has not been fetched: its
row may still have the payer's name from the refunded payment's settlement. The columns are shown only if some
row has a value for them. The fees are not added up, because the sum would lack the fees of the settlements whose
report has not been fetched. If the trial's organizer has been changed, the new organizer's report does not show
the earlier organizer's settlement, its fee or the payer's name given in it.

## Whose name is the payer's

*{t:paymentReport.columns.payer}* is the name typed on the entry. It is not the account holder's name: if
the fee was paid from another person's account, Paytrail's report may show a different name. Look for the
same payment or refund by its reference, amount and time then.

If Paytrail has given the payer's name, it is in a column of its own,
*{t:paymentReport.columns.reportedPayer}*. The name comes from the report of the payment's settlement, so the
column is also empty when that report has not been fetched or the settlement was paid to another club. A refund's
row has the name of the refunded payment's payer, but the column is empty if the account number was asked for by
email.

A refund's row names the payer of the refunded payment. If Paytrail asked for an account number by
email for the refund, the row names the person it was asked from.

Old payments, and old refunds for which an account number was asked for by email, were stored without
the payer's name. For them the report shows the entry's current payer, with
*{t:paymentReport.payerSource.current}* under the name. The name may have been changed since the
payment or the refund.

## The Excel file

**{t:paymentReport.download}** downloads the same month's rows as an Excel file. The amounts are in
euros and refunds are negative, so the amount column can be added up as it is. The column
*{t:paymentReport.columns.payerSource}* says on every row whether the payer was stored with the
transaction or is the entry's current payer.

The file also has the ids that the table on the page leaves out:
*{t:paymentReport.columns.transactionId}*, for refunds
*{t:paymentReport.columns.paymentTransactionId}*, and *{t:paymentReport.columns.reference}*. The file has
people's names in it, so keep it as you keep the club's other bookkeeping records.

## One settlement's report

A settlement is a sum Paytrail has paid to the club's account at one time. Its report tells which payments
and refunds the sum is made of, and how much Paytrail has deducted in fees.

Choose **{t:paymentReport.scope.settlement}**. Koekalenteri fetches the list of the club's settlements from
Paytrail, and *{t:paymentReport.settlement.choice}* has the newest one chosen. A settlement is known by its
day of payment and its reference. Paytrail does not give every settlement a reference, and then only the day
is shown.

Press **{t:paymentReport.settlement.fetch}**. Paytrail sends the report after a moment, and the page shows it
when it comes. If it does not come in a minute, the page says so, and
**{t:paymentReport.settlement.lookAgain}** looks whether it has come since. A fetched report stays in
Koekalenteri and need not be fetched the next time. **{t:paymentReport.settlement.fetchAgain}** asks Paytrail
for a new report. The earlier one is shown until the new one comes, and stays if it does not.

!shot[PaymentReportPage/settlement-report] One settlement's payment report

The settlement's totals are above the table:

| Line | What it says |
| --- | --- |
| *{t:paymentReport.totals.payments}* | the number and the sum of the payments listed |
| *{t:paymentReport.totals.refunds}* | the number and the sum of the refunds listed, with a minus sign |
| *{t:paymentReport.settlement.totals.unlisted}* | Koekalenteri's payments and refunds whose details are incomplete, for example because the trial is gone |
| *{t:paymentReport.settlement.totals.unknown}* | Paytrail's transactions that Koekalenteri does not know, such as refunds made in the merchant panel |
| *{t:paymentReport.settlement.totals.fees}* | the fees of the settlement's transactions together, those not listed too, with a minus sign. If the page says that a transaction's fee is missing or could not be read, it is not included |
| *{t:paymentReport.settlement.totals.deposit}* | the lines above added up |

The two lines in the middle are left out when there are no such transactions.

**Compare the computed settlement with Paytrail's own settlement report.** Paytrail's monthly fee and the
money the club has transferred to Paytrail for refunds are not in what Koekalenteri receives. The sum on the
bank statement may therefore differ from the computed one even when every row is right.

Sometimes the line *{t:paymentReport.settlement.totals.deposit}* says
*{t:paymentReport.settlement.noSum}*. The report then has something that could make the sum wrong, and the
page tells the reasons. See the settlement's sum in Paytrail's settlement report in that case. The line
*{t:paymentReport.settlement.totals.fees}* says the same if no fee could be read from the report.

The table has the same details as the month's report, but it always has the column
*{t:paymentReport.columns.fee}*, and never the column *{t:paymentReport.columns.settlement}*, because every row
is of the same settlement.
The fee is empty if Paytrail has not reported it.

- If Paytrail's amount is not the same as Koekalenteri's, the row shows both. The settlement's totals then use
  Paytrail's amount.
- Paytrail's fees may have parts of a cent. A row's fee is rounded to a cent, but the total is rounded only at
  the end. The rows' fees together may therefore differ a little from the total.
- A payment or a refund is in the settlement of the club the money was paid to, even if the trial's organizer
  has been changed since.

**{t:paymentReport.download}** downloads the same rows as an Excel file. Below the rows it says which settlement
this is and when its report was fetched, and then come the settlement's totals and the notes. The day of
payment (or the day the settlement was created, if the day of payment is not known) and the reference are in
the file's name too. The column
*{t:paymentReport.columns.reportedAmount}* has every row's amount by Paytrail, and the column
*{t:paymentReport.columns.fee}* the fee before rounding.

If too many requests have been sent to Paytrail, the page says when you can try again. If the club has no
Paytrail account in Koekalenteri, its settlements cannot be fetched, but the month's report works.

## One trial's report

A trial's payments and refunds can also be seen in a report of their own, though they are spread over
several months. Open the trial and press **{t:paymentReport.title}** in the *{t:eventManagement.actions}*
section of the *{t:eventManagement.tabs.management}* panel, or select the trial in the event list and
press **{t:paymentReport.title}** above the list. A cancelled trial's report opens from the list. After
the trial's day, a cancelled trial is in the list only when **{t:showFinishedEvents}** is on. On a
phone this button is not above the list. Everyone with a role in the club that organizes the trial now
sees the report.

!shot[EventPaymentReportPage/event-payment-report] One trial's payment report

The report has all the completed payments and refunds of the trial in order of time, those of cancelled
and unfinished entries too. The rows, the settlements, the payers' names and the Excel file are like those
of the month's report, and the totals are the whole trial's. A refund in progress comes to the report when it
completes.

The report is gathered from the trial's entries. If an entry is no longer in Koekalenteri, its payment
or refund is not in the trial's report or its totals. It is in the club's monthly report, where its row
says *{t:paymentReport.registrationMissing}*.
