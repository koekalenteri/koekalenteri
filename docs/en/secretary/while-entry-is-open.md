---
title: While entry is open
audience: secretary
order: 20
covers:
  - src/pages/admin/EventViewPage.tsx
  - src/pages/admin/eventViewPage/ClassEntrySelection.tsx
  - src/pages/admin/eventViewPage/classEntrySelection/**
  - src/pages/admin/eventViewPage/InfoPanel.tsx
  - src/pages/admin/eventViewPage/RefundDialog.tsx
  - src/pages/admin/eventViewPage/RegistrationDialogBase.tsx
  - src/pages/admin/eventViewPage/RegistrationEditDialog.tsx
sourceHash: 016edf
---

While entry is open the calendar does most of the work by itself: entries accumulate, payments
are recorded, and entrants change and cancel their own entries through their own links. What is
left for the secretary is keeping an eye on things, and the cancellations and refunds that do not
arrive through the calendar.

## Keeping an eye on the entries

Pick the trial in the event list and press **{t:registrations}** — or double-click the trial. On the
event page each class has a tab of its own, and the class's entries are divided into three
sections:

| Section | Who is in it |
| --- | --- |
| Osallistujat (participants) | those who have a place, grouped by trial day and group |
| Ilmoittautuneet (entered) | everyone else who entered; while entry is open, practically everyone |
| Peruneet (cancelled) | those who cancelled, with their reason |

Every new entry lands in *Ilmoittautuneet* and stays there until the secretary moves it to the
participants once entry has closed. These three headings are shown in Finnish whichever language
the rest of the page is in.

A dog's details can be checked in Koiranet, the Kennel Club's dog database: the icon beside the
registration number opens the dog's page in a new tab. A click on the number itself copies it. If
Koiranet does not know the number, it opens its front page, where the dog can be searched for by name.

!shot[ClassEntrySelection/class-entry-selection-groups-and-reserve] A class's entries in their three sections

The **{t:eventManagement.tabs.management}** panel on the right shows, per class, how many have been moved to the
participants, how many are on the reserve list and what the calendar expects next. Its *{t:eventManagement.tabs.auditTrail}* tab lists everything that has been done to the trial.

!shot[InfoPanel/info-panel] The Event management panel

Keeping an eye on things needs no action of its own. If entries come in such numbers that another
judge is engaged, the trial's details are edited with the event list's **{t:edit}** button: the judge
is added in the Judges section, and the number of places is raised in the **{t:event.classesSectionTitle}**
section, called **{t:event.placesSectionTitle}** on a trial without classes.

## Recording a cancellation

An entrant can cancel through the link in their confirmation message, and then the cancellation
shows under *Peruneet* with its reason. Not everyone does, though; some send the cancellation by
email — and then the secretary records it:

- open the menu at the right end of the entry's row (⋮) and choose **{t:registration.actions.cancel}**, or
- drag the entry into *Peruneet*.

The cancellation takes effect at once. Cancelled entries stay visible in their own section, so
nothing is lost.

## Refunding a payment

If an entry is cancelled for an acceptable reason, the payment can be refunded right away. Open the
menu on the entry's row (⋮) and choose **{t:registration.actions.refundPayment}**.

!shot[RefundDialog/refund-dialog-open] Refunding a payment

The dialog first shows the entry's cart as it is now, then lists its payments below it. Pick the
one to refund, and the dialog says who is marked as its payer ([Payments](/docs/admin/payments) tells
where the name comes from). Enter a *{t:registration.refundDialog.handlingCost}* if the club
keeps one, and add an internal comment if you like — the entrant does not see it. **Refund** makes
the refund through Paytrail. The money goes back to the payment method it was paid with, or to an
account whose number Paytrail asks the entry's payer for by email. The refunded amount
then shows on the entry's row. A refund still pending shows in the dialog and is taken off what can be
refunded, until it is done or has failed.

If a notice *{t:registration.duplicatePayments.title}* shows above the class lists, a dog's entry was
paid twice and that payment waits for your refund. Refund it from the notice's row;
[Payments](/docs/admin/payments) tells more.

A refund can also be made directly in Paytrail's merchant portal, usually by the club's treasurer.
The treasurer then needs the payment date and the payer's name. Both show in the refund dialog once the
payment is selected: the payment's time in the list, and who is marked as the payer below it. Then close
the dialog with **{t:cancel}**, since the refund is made in the portal.

## When the price changes

If you edit an entry and its price changes, the calendar asks after the save whether you want to send
a payment request, when something is still owed and the entrant can pay it.
[Payment request](/docs/secretary/after-entry-closes) tells more.
