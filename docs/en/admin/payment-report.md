---
title: Payment report
audience: admin
order: 45
covers:
  - src/pages/admin/PaymentReportPage.tsx
  - src/pages/admin/paymentReportPage/**
  - src/lib/paymentReport.ts
  - src/lambda/lib/paymentReport.ts
  - src/lambda/GetPaymentReportFunction/**
sourceHash: 11927c
---

The payment report gathers one month's payments and refunds of the club's trials. With it the trial
secretary or the treasurer can compare Koekalenteri with Paytrail's monthly report and write the
vouchers for the club's bookkeeping.

## Opening the report

The report is in the admin menu under **{t:paymentReport.title}**, and everyone with a role in the club
sees it. With several clubs, choose one under *{t:organization}*; an only club is chosen already.
*{t:paymentReport.month}* starts at the previous month. The current month can be chosen too, but its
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

## Whose name is the payer's

*{t:paymentReport.columns.payer}* is the name typed on the entry. It is not the account holder's name,
which Koekalenteri does not know: if the fee was paid from another person's account, Paytrail's report
may show a different name. Look for the same payment or refund by its reference, amount and time then.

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
