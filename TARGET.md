# Target

Where Koekalenteri is headed. A design, a plan and a review compare the change with this page: a
change either moves the application toward a goal below, keeps what is there working, or does not
belong. Jira holds the individual needs; this page says what they add up to.

## The aim

**One volunteer secretary can run a trial from publishing it to handing over its results, with
Koekalenteri as the only tool, whatever the discipline and whether the trial is official or not.**

When two pieces of work compete, the order of whose work gets easier is:

1. the trial secretary,
2. the participant,
3. the people of the trial day: post and class secretaries, judges, spectators,
4. the club and the breed organisations.

A participant's need goes first when meeting it also saves the secretary work: an entry that is right
from the start is one the secretary does not have to correct.

## Goals

### 1. A trial's format is described, not coded

A format (NOU, NOME-A, NOWT, tolling, MEJÄ, VEPE, a club's own) is one definition that says:

- its classes and the order a dog moves up in them,
- who may enter, per class and by the date a rule is in force,
- what the entry form asks beyond the common fields, such as a second handler or help offered with
  laying tracks,
- how a dog's work is recorded and scored: a judge's result, equal exercises, a rubric of unequal
  parts, a sum over weeks,
- how dogs are placed, and which results and marks exist,
- whether there are posts, a live view, teams, a qualifier and a final.

Entry, selection, start lists, results and statistics read the definition. Adding a format adds a
definition and the parts no earlier format has, not a branch in every view.

An unofficial trial may follow an official format or be a format of its own. Both use the same
definition, and the secretary chooses from what the formats offer: there is no general form builder.

### 2. The application proposes, the secretary decides

For the choice of participants the application checks the rules, orders the entries by priority, draws
lots where the rules say so and shows the reason for each dog's place. The secretary accepts the
proposal or changes it, and a change is recorded with who made it.

- The same mechanism serves the organiser's priorities, district championships and Finnish
  championships; only the rules differ.
- Nothing reaches a participant as a side effect of moving a dog. The secretary sees who is about to
  get which message, and sends it.

### 3. Every phase has a view of its own

The secretary always sees what the trial needs next. Planning, entries, selection, the trial day and
the results are separate views, each answering that phase's questions.

- Managing entries looks the same on every day. The trial day is a view of its own, not a variant of
  the entry list.
- What is done at the trial venue works on a phone: receiving the dogs, start numbers, posts, results.
- Someone who helps for a day gets a link to their own part and needs no account. A link can be
  revoked.

### 4. A participant enters right the first time and always knows where they stand

- Finding a suitable trial: by discipline, class, time and place, as a list or a calendar.
- Entering: the dog's details and results come by themselves, and what is missing or not allowed is
  said on the form, before the entry is sent.
- After entering: the place, the payment, the messages and the changes are on the entry's own page. A
  participant is told when something changes for them; what the secretary's move causes, the secretary
  sends (goal 2).
- In the participant's language. Finnish and English cover the participant's whole path; Swedish is
  added the same way.

### 5. Money and records take care of themselves

- Paying, refunding and reminding happen in the application, and the club's treasurer gets a record
  that matches the payment provider's report.
- Results are entered once. Official results go on to the Kennel Club (Omakoira) from here, corrections
  included.
- Statistics are derived from the data the trials already produce. Nobody enters anything for them.

## Foundations

These hold for every change and need no goal of their own to justify the work:

- **One place per rule.** The browser and the backend apply the same rule from the same module.
- **New personal data has a reason and an end.** A change that stores it says what it is for and how
  long it is needed, and what is shown in public is a decision, not a default.
- **Safe to release at any time.** Main can be released after every change; a finished feature is not
  held behind a permanent switch.
- **Cheap to run and to maintain.** The application is run by volunteers for clubs: a new service, table
  or dependency has to earn its upkeep.

## Outside the target

- **Being the register.** Omakoira holds the official results, and the chief judge confirms them there.
  The trial report is written there too.
- **Choosing participants without the secretary.**
- **A general event platform.** It serves dog trials and the clubs' own events around them, not dog
  shows or club membership registers.
- **Hosting video.** A remote trial links to where the video is.

## Order

1. **The format definition**, moved to one piece at a time and proven with the formats in use today.
   The new disciplines, remote trials, championships and the priority proposal all build on it.
2. **The proposal for choosing participants**, with the organiser's priorities first and the
   championships after it.
3. **The trial day view**, with receiving the dogs at the venue.
4. **The first format from outside the retriever trials**, which shows whether the definition holds.

These four are the large steps that others build on. All other work, for the secretary as well as the
participant, goes on beside them in the order of whose work gets easier, and fixes and security wait
for none of it. Only the next step is designed in detail. A later one stays a line here until its turn.

## Changing this page

This page changes only by a pull request of its own that the maintainer decides on. Work that finds the
target wrong or silent proposes the change here first instead of deciding it in the code.
