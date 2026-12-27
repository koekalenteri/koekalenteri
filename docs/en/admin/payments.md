---
title: Payments
audience: admin
order: 40
covers:
  - src/pages/PaymentPage.tsx
  - src/pages/PaymentResultPage.tsx
  - src/pages/components/PaymentDetails.tsx
  - src/pages/admin/OrganizerListPage.tsx
  - src/pages/admin/organizerListPage/**
  - src/pages/admin/eventViewPage/RefundDialog.tsx
  - src/pages/admin/eventViewPage/DuplicatePayments.tsx
  - src/pages/admin/eventViewPage/refundDialog/**
  - src/lambda/lib/payments/payment.ts
  - src/lambda/lib/payments/paymentWorkflow.ts
  - src/lambda/PaymentCreateFunction/**
  - src/lambda/GetDuplicatePaymentsFunction/**
  - src/lambda/RefundCreateFunction/**
sourceHash: f7abfb
---

Koekalenteri is a web shop: the entrant pays the entry fee in the calendar, and the money goes
through Paytrail straight to the organising club. This page says how the payments flow, what a
club has to do before its first trial, and what it costs.

## How a payment travels

The entrant pays on Paytrail's payment page the way they choose: online bank, card or mobile
payment. The payment methods are Paytrail's, not the calendar's, and the selection is whatever
Paytrail offers at the time.

!shot[PaymentPage/payment-page-methods-desktop] Choosing the payment method before going to Paytrail

The trial's details set the *{t:paymentTime}*: either *{t:paymentTimeOptions.registration}*, where
only a paid entry gets through, or *{t:paymentTimeOptions.confirmation}*, where the entry is saved
at once and the payment link goes out with the participant notification. In the latter, the
invitation reaches the entrant only once the place has been paid for.

The payments run as Paytrail's *shop-in-shop*: SNJ is the main merchant, responsible for the
calendar and the technical side of paying, and every club using the calendar is a sub-merchant of
its own. The money does not pass through SNJ:

1. The entrant pays.
2. Paytrail receives the payment, works out the settlements and deducts its fees.
3. Paytrail settles the funds to the club's account monthly. The settlement made on the first of
   the month holds the previous month's payments less the refunds, and is paid on the second
   business day.

The settlement report goes as a PDF to the address set as the reports' recipient on the
*Asetukset* (settings) tab of Paytrail's merchant panel, and every report is found under the
panel's *Tilitysraportit* (settlement reports). The calendar's own
[Payment report](/docs/admin/payment-report) shows the month's payments and refunds with their trials
and dogs, to compare Paytrail's report with. The same report can be had of one settlement, with
Paytrail's fees, and of one trial, over all its months. Once a settlement's report has been fetched, the
month's and the trial's reports also tell the settlement and Paytrail's fee of its rows,
and the payer's name if Paytrail has given it.

## Refunding a payment

The trial secretary refunds a payment straight from the calendar: from the entry's row menu (⋮),
**{t:registration.actions.refundPayment}**. The refund goes to the payment method the payment came
from, and the club can keep a handling fee of the amount put in the
*{t:registration.refundDialog.handlingCost}* field. With some payment methods Paytrail asks the
entry's payer for an account number by email, and the refund shows as pending until the payer has
answered.

Once a payment is selected, the dialog says who is marked as its payer. The name is the one the entry
had as its payer when the payment was started. The name does not tell whose account the payment came
from, so the money can also go back to another person's account. If the entry's payer has been changed
since the payment, the dialog names the present payer too: that is whom Paytrail asks for the account
number, if the refund needs one. An old payment may lack the name. The dialog then says that no payer is
recorded, and shows the entry's present payer separately.

The entry's audit trail says who the payment was refunded to: the refund's row has the name of the
person marked as the payer. If the account number was asked for by email, the row names the person it
was asked from. If the payment has no payer recorded and no account number was asked for, the row has no
name.

The refund and the handling fee together can be at most what is left of the selected payment and of
the entry's money. A refund still pending counts, so the same money cannot go back twice. If a refund
fails, its amount can be refunded again. If someone else got to the same money first, the calendar
refuses the refund and says how much is left.

A payment can be refunded for an entry that keeps its place too, when more was paid than the entry
now costs: the secretary has removed an extra service, say, or corrected the fee to the member
price. The dialog then offers to refund the overpaid part first, without a handling fee. With
several payments, it selects the latest one the part can be returned from. For any
other amount, choose *{t:registration.refundDialog.wholePayment}* and enter the part to keep in the
*{t:registration.refundDialog.handlingCost}* field; the *{t:registration.refundDialog.refundTotal}*
line shows what goes back.

Above the transactions the dialog shows the entry's cart as it is now: the participation fee, any
optional services, what has already been paid and what is still to be paid.

!shot[RefundDialog/refund-dialog-open] Refunding a payment from the calendar

### {t:registration.duplicatePayments.title}

Once a dog has another completed entry, the payment page of its old, unfinished entry no longer offers
payment methods and says the entry can no longer be paid. A Paytrail tab already open cannot be stopped:
if the payment is made there, the money reaches the club but the entry is not completed. It does not show on
the class lists, in the groups or in the counts. The payer is told on the entry's page that the
payment goes back through the secretary.

These payments show in the trial's view above the class lists, in a notice of their own, and only when
there is something to refund. A row shows the dog, the payer, the amount to refund and when it was
paid. **{t:refund}** opens the same refund dialog as the menu on an entry's row; the handling cost is
zero to begin with, and can be changed. While the refund is under way the row says
*{t:registration.duplicatePayments.refundPending}*. Once it is done the row goes away and the payer's
page says *{t:paymentStatus.refunded}*. If the refund fails, the row stays and it can be tried again.
The payer gets the ordinary refund message.

The notice does not know of a refund made in Paytrail's merchant panel: refund these payments from
the calendar, or the row stays.

!shot[DuplicatePayments/duplicate-payments] Payments charged twice in the trial's view

A refund only goes through if the club's Paytrail account holds a balance. Right after a
settlement it holds none, and the treasurer then moves money to the account with the merchant
panel's *Siirrä varoja* (transfer funds) function: the sum is paid by online bank and shows in
the balance at once. The transfer needs the *Palvelun maksujen hallinta* role in the panel. What
is left of the transferred money after the refunds is settled to the club with the next
settlement. A refund can also be made straight from the panel's *Maksutapahtumat* (payments)
view; the secretary then tells the treasurer the payment date and the payer's name.

## What it costs the club

Paytrail charges for its service directly from the club's sub-merchant account. The prices are
Paytrail's list prices; in spring 2024 they were 9.90 € + VAT per month while the service is
active, 0.55 € for every successful payment, and for card, mobile and invoice payments a further
2 % of the sum. Of a forty-euro entry fee, then, 0.55 € went to Paytrail with a bank payment and
1.35 € with the other methods.

The monthly fee runs only while the service is active. The club activates and deactivates its
account itself through Paytrail's customer service. Deactivate it when no trials are coming, and
agree who activates it before the next trial's entry opens. With an inactive account the entry
stops at the payment: the entrant is told, instead of a payment, that creating the payment failed
at Paytrail, with the reason Paytrail gave.

## The sub-merchant agreement

Before its first trial the club makes a sub-merchant agreement with Paytrail. SNJ starts it once
the club has sent its business ID and a contact person's email address to SNJ's calendar
coordinator. A club that does not yet have credentials for the calendar asks for them first from
nome@snj.fi.

1. SNJ creates the sub-merchant, and the contact person gets a link to Paytrail's merchant panel by
   email.
2. The contact person creates an account in the panel and completes the order form: the club's
   details, contacts with their purpose (commercial, technical, customer service), billing details
   and the account number as IBAN with its BIC.
3. Under *Omistajat ja edunsaajat* (owners and beneficiaries) every board member is entered (name,
   personal identity code, nationality) — a club has no owners, and the agreement is not approved
   without every board member. Politically exposed persons (PEP) are declared if there are any,
   and a trade register extract from PRH showing the right to sign is attached.
4. The agreement is signed by the club's official signatories; the contact person can send them a
   signing invitation from the panel.
5. Once everyone has signed, Paytrail processes the order and confirms the approval by email. The
   agreement is in force at once and the account active — if the service is not needed yet,
   deactivate the account so the monthly fee does not run for nothing.

The merchant panel is where payments are followed, settlement reports fetched, funds transferred,
settings changed and users managed. At least the treasurer should have access to it.

The club's Paytrail merchant ID is recorded in the calendar on the administration's
**{t:organizations}** page (*{t:organizer.paytrailMerchantId}*); SNJ's calendar coordinator does
that once the agreement is in force. Without the ID the entrant sees the message
*{t:paymentPage.error412}* instead of a payment.
