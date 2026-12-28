---
title: Your entry
audience: participant
order: 20
covers:
  - src/pages/RegistrationListPage.tsx
  - src/pages/registrationListPage/**
  - src/pages/RegistrationEditPage.tsx
  - src/pages/RegistrationInvitation.tsx
  - src/pages/PaymentResultPage.tsx
  - src/pages/components/CancelDialog.tsx
  - src/pages/components/RegistrationEventInfo.tsx
  - src/pages/components/RegistrationForm.tsx
  - src/lib/registration.ts
sourceHash: 4338b1
---

The link in your confirmation email opens your entry's own page, headed **{t:entryList}**. The
same link works for the whole trial: through it you pay, accept your place, change your details
and, if need be, cancel the entry. The calendar's other messages — the place notification, the
reserve notification and the invitation — each lead to the same page, usually straight to the
part the message is about.

The top of the page shows the trial: its dates, venue, organizer, judges, entry period and the
contact details the organizer chose to show. If the organizer has said whether the trial or
training is held with game or with dummies, it is under *{t:event.retrieveType}*. Below it are your own status, the dog you entered
and **{t:paymentDetails}**, which itemizes the price of your entry with the choices you made.

## Your status at a glance

The box on the right says three things: whether you have priority, whether the fee is settled
and what stage your entry is at.

!shot[InfoBox/info-box-part-missing] The status box, with part of the fee still unpaid

| Line | What it can say |
| --- | --- |
| priority | *{t:registration.priority.hasPriority}* or *{t:registration.priority.noPriority}* — the grounds for priority are in the trial's details |
| payment | *{t:paymentStatus.success}*, *{t:paymentStatus.missing}*, *{t:paymentStatus.waitingForConfirmation}*, *{t:paymentStatus.pending}*, *{t:paymentStatus.refunded}*, *{t:paymentStatus.notCharged}* or *{t:paymentStatus.duplicate}*; when part of the fee is missing, the line names the amount |
| stage | *{t:registration.status.received}*, *{t:registration.status.placeOffered}*, *{t:registration.status.confirmed}*, *{t:registration.status.confirmedAndInvitationRead}* or *{t:registration.status.cancelled}* |

The same facts appear as icons on the dog's row; hover over the icons to see what they mean.

## Paying

When there is something to pay, the payment line has a **{t:registration.cta.pay}** button and
the dog's row a euro sign named *{t:registration.actions.pay}*. Both take you to Paytrail's payment
page. When you return from the payment, the page says *{t:registration.notifications.paymentVerifying}*
and the status updates by itself in a moment. If the return from the payment cannot be verified, the
page says *{t:registration.notifications.paymentNotConfirmed}* and goes back to the choice of payment
method.

The return from the payment opens your entry for about an hour after the payment was processed, and
for a day at most from when you started to pay. If you open it later, or it cannot be verified, and
it opens in another tab or browser than the one you left to pay in, the page only says what became
of the payment. Go back to the tab where you started the payment, or open the entry from the link in
your confirmation email. When the trial is paid at entry, the confirmation is sent only once the
payment has succeeded: if the payment failed and you have received no email, enter again or contact
the trial secretary.

!shot[PaymentReturnNotice/payment-return-failed] A return from a failed payment, opened late

The fee can still be paid for a week after the trial's last day, even if your class has already
been judged: the **{t:registration.cta.pay}** button, the euro sign on the dog's row and the
payment link work until the end of the seventh day. After that the page and the payment link say
the entry cannot be found, and a payment can no longer be started.

If the dog already has another entry to the same trial, the payment page of its old, unfinished entry
no longer offers payment methods and reads *{t:paymentPage.error410}*

If an old, unfinished entry still gets paid, on a Paytrail tab that was already open, after the dog's
other entry has already been paid, the line
reads *{t:paymentStatus.duplicate}* and this entry cannot be paid. The secretary refunds the payment,
and the line then reads *{t:paymentStatus.refunded}*.

The button shows only while something is unpaid. If the trial is paid only once you have a place,
the payment line reads *{t:paymentStatus.waitingForConfirmation}* until the secretary offers you
one. From then on the line reads *{t:paymentStatus.missing}* and the button is there, also before
you have accepted the place. If the trial has been cancelled or costs nothing, nothing is charged:
the line reads *{t:paymentStatus.notCharged}* and there is no button. Something may also become payable later, if the
secretary corrects your entry so that its price rises — by removing a membership tick, say. The
line then names the missing amount and the button comes back. Once you have paid the missing
part, you get a receipt and the message *{t:registration.email.subject_update}*.

If the secretary refunds part of the payment, the overpaid part say, the payment details show a
*{t:registration.refunded}* line under the amount paid, and what is left to pay is counted after
the refund.
If a handling fee was kept from the refund, it shows on a line of its own,
*{t:registration.refundHandlingCost}*. The fee is the price of the refund and does not count as
paid towards the entry fee.

If you are on the reserve list and do not get a place, the secretary refunds the fee. The payment
line then reads *{t:paymentStatus.refunded}*, and nothing is asked of you. Should you get a place
later, the fee is payable again, and the payment line and the **{t:registration.cta.pay}** button
come back.

## Accepting your place

Once the secretary has picked the participants, you get a place notification. Its link opens the
page and the dialog **{t:registration.confirmDialog.title}**; the same dialog opens from the status
box's **{t:registration.confirmDialog.cta}** button while the stage is
*{t:registration.status.placeOffered}*. Accepting tells the secretary you are taking the place, and
shows on your row as a tick.

A place can be accepted only while the dog has one. If the dog has been moved to the reserve list
after the place notification, the stage is *{t:registration.status.received}* and there is no button
for accepting. If you had not yet accepted the place, the link of the old place notification then
opens the page and says:
*{t:registration.notifications.placeNotHeld}* Once the dog has a place again, the button
comes back, unless you had already accepted the place.

If payment was set for confirmation, accepting is followed by the dialog
**{t:registration.paymentDialog.title}**, whose **{t:registration.paymentDialog.cta}** button
takes you to pay. The invitation is sent to you only once the place has been paid.

Once the trial is over or your class has been judged, the place can no longer be accepted. If the
fee is still unpaid then, the place notification's link opens the dialog
**{t:registration.paymentDialog.title}** straight away. A payment made after the trial no longer
brings an invitation.

## Changing your details

In the menu at the right end of the dog's row (⋮), **{t:registration.actions.edit}** opens the
same form you entered with. Changes are saved with **{t:registration.cta.saveChanges}**. The form
can be edited while entry is open, and again on the trial days until the end of the last one.
From the close of entry until the trial starts, while the places are given out, and once the trial
is over or your class has been judged, the details are shown but cannot be changed. Once the dog
has a place, you can no longer change its class, days, reserve choice, breeder, owner, handler or
results. Once
the entry has been paid, you can no longer change the dog, the membership details, the cost chosen
or the additional services, even while entry is still open. In these cases changes are arranged
with the secretary. A cancelled entry opens under the heading
*{t:registration.state.cancelled}*.

## Cancelling the entry

Cancel the entry from the row's menu (⋮) with **{t:registration.actions.cancel}**. The dialog
says which dog's entry to which trial you are cancelling and asks for the reason: the dog in
season, the handler or the dog taken ill, another reason, or *{t:registration.cancelReason.gdpr}*.
For an illness, the dialog reminds you that a refund needs a doctor's or a vet's certificate sent
to the secretary. **{t:registration.cancelDialog.cta}** takes effect at once, and the secretary is
told.

!shot[CancelDialog/cancel-dialog-open] The reason is picked before confirming

From the day before the trial on, cancelling cannot be done in the calendar; the dialog asks you
to contact the secretary directly. The refund terms are in the Kennel Club's
rules, which the link at the foot of the dialog opens.

## The invitation

The invitation arrives by email. Opening its link marks the invitation as read, and the secretary
sees that. If the invitation carries an attachment, the link opens a page with the trial's and
the dog's details and the buttons **{t:invitation.open}** and **{t:invitation.download}**; if the
organizer has updated the attachment, the page says when. Without an attachment the link goes
straight to your entry's page, where the stage is now
*{t:registration.status.confirmedAndInvitationRead}*.
Once the trial is over, the invitation's link no longer opens the invitation or its attachment;
the page says *{t:invitation.openingFailed}* instead.

!shot[RegistrationInvitation/registration-invitation-open] The invitation's attachment is opened or downloaded
