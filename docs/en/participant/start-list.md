---
title: Start list and results
audience: participant
order: 30
covers:
  - src/pages/StartListPage.tsx
  - src/pages/startListPage/**
sourceHash: ee710c
---

The start list is the trial's public page, where the organizer publishes the participants, the
start numbers and in the end the results. It needs no login and no link from an email: it opens
from the trial's details in the calendar once the organizer has published the list for at least
one class. Before that the page reads *{t:error.startListNotAvailable}*.

## What the list shows

The list runs day by day and class by class. An unofficial trial's own classes come in the order
the organizer gave them and show by their names, in the copied and the downloaded list too. A
class's heading names its judges, and where a day
is split into a morning and an afternoon, each group is its own section. For every dog and handler
the list gives the start number, breed, titles, name, registration number and date of birth, the
parents, the owner and handler, and the breeder. A withdrawn dog stays in its place marked
*{t:startList.absent}*, so the numbers do not shift because of a cancellation.

!shot[RegistrationDetails/start-list-result] A dog's row, with its result already on it

In a trial scored by exercise (NOWT), the class heading is followed by the class's running order as
posts, for example "ALO: posts 1, 2, 3, 3", when the organizer has laid one out. The posts come in
the order of the exercises, and a post twice means two exercises at that post. When a class is split
into start number ranges, each range has a line of its own, and the ranges show only once the class's
start numbers are published.

!shot[ParticipantList/start-list-rotation] The classes' running orders: ALO does its last two exercises at post 3, AVO is split into two number ranges

The page updates by itself when the organizer publishes the list or more of it, hides it or records
a cancellation; there is no need to reload it.

## Team competition

When the trial has a team competition, the list opens by team, and above the list you can choose
**{t:startList.byTeam}** or **{t:startList.byOrder}**. The running order is the same list, day by
day and class by class, as without teams.

By team, each day shows the teams that have dogs on that day's list, in number order: first
*Team 1* and the team's name, then its dogs. A dog's row is the same as otherwise, with the dog's
code in its team in front, for example *1A*. When the day's list holds dogs of more than one
class, the class comes before the code, for example *AVO 1A*. In a trial of several days, a team
is shown under each day with those of its dogs that are on the list that day. The dogs in no team
come after the teams, under the heading *{t:startList.noTeam}*. There are no class headings by
team, so when a class's order is not final yet, the day shows the same note for the class as its
heading does in the running order, for example *AVO ({t:startNumbersNotPublished})*.

The letter is the dog's place in its team. When a team's dog is a reserve, is not shown yet or has
withdrawn, its letter stays unused, so a team may have 1A and 1C without 1B. A withdrawn dog is not
shown by team at all; in the running order it stays in its place marked *{t:startList.absent}*.

!shot[ParticipantList/start-list-teams] A two-day team competition by team: on the first day the teams hold dogs of two classes

### Team results

In a trial where dogs score points (NOWT), a team's points are its dogs' points added up over the
whole trial, whatever their class. The organizer can limit the points to some days, for example the
qualifying day without the final; the other days' results then do not count for the team. A dog with no result brings the team no points. The teams
are placed by their total, and teams level on points share a place, for example 1, 2, 2, 4. A tie
for first place is decided by a run-off task: its winner is first and the others share the next
place. Until then they share first place.

A team's place and points show in its heading once the secretary has published the results of every
dog of the teams in its series, for example *place 2, 170 points*. Before that no team of the series
shows a result, nor while one of the series' teams' dogs is not on the list yet, for example because
its start number has not been entered. In a trial without series, all teams are one series. In a
trial of several days, the same line heads the team under every day. The teams that were level for first
place also show *({t:startList.teamRunOff})*. Where the points are limited to some days, the line
ends with the days they come from, for example *place 1, 90 points, from the results of Fri 2.10.*
In a trial without points the teams have no result.

!shot[ParticipantList/start-list-team-standings] The team results: teams 1 and 2 were level on points, and team 2 won the run-off

### Series

A team competition may have several series, for example an open series and a breed series. Then the
teams are divided into series, each under its series' name, and the teams in no series come first.
Each series is placed on its own: every series has its own first place and, for a tie, its own
run-off task. The series' name shows in the page's language where the organizer has given it in that
language, and otherwise in Finnish.

!shot[ParticipantList/start-list-team-series] A team competition in two series: team 4 is in no series, and each series has its own first place

## When the order is final

The organizer publishes the list and the start numbers separately, and the class heading says
which stage the class is at:

| Note in the heading | What it means |
| --- | --- |
| *{t:startListNotPublished}* | the class's participants are not shown yet; the heading is there so the class is known to be coming |
| *{t:startNumbersNotPublished}* | the participants are in alphabetical order and the number does not yet say when a dog runs |
| no note | the numbers have been drawn and published, and the list is the running order |

In a multi-day trial the numbers can be published one day at a time, so one day's class can be
final while another is still alphabetical.

## Results

Once the organizer has published a class's results, the last line of each dog's row is its
result: the class and the prize, AVO1 for example, or a nought or a dash as the rules say. If the
judge stopped the trial, an injured or ill dog's included, the result carries the mark
*{t:results.marks.interrupted}* after it. A handler's own withdrawal carries none. A dog with a
certificate has *{t:results.certificates.cert}*, or with a reserve certificate
*{t:results.certificates.resCert}*, after its result. In a working test (NOWT)
the result is followed by the dog's points out of the round's maximum and the percentage as a whole
number, for example *AVO1 65/80 pts 81%*. A round that ended early shows the points earned until
then, after the nought or the dash. A dog that earned a prize also shows its rank in its class that
day, for example *Place 2*; dogs with equal points share a rank.
Results are published class by class, and day by day in a trial of several days, so the page can
show classes with results beside classes that have none yet.

Publishing shows the results only on the calendar's start list. In an official trial the organizer can
send the results from the calendar to the Kennel Club's Omakoira as a separate step, and they reach the
breeding database from there. In Koiranet a result shows dimmed on the dog until the judge has confirmed
it.
