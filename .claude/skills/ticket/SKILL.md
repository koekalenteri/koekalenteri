---
name: ticket
description: Take one Jira issue from pickup to a reviewed pull request with green CI and no new Sonar issues. This session orchestrates; an implementer subagent does the work, reviewer subagents check it from separate angles, and a ci-watcher digs out every red check and Sonar finding. Use when the user hands over an issue key, e.g. "/ticket KOE-1490".
---

# /ticket <KEY>

This session is the orchestrator. It does not edit code. It routes work and feedback between
the agents defined in `.claude/agents/`, and checks the outcome from the source, not from their
reports. The gate is the pull request and the merge queue: the orchestrator queues a finished PR
(step 6), except the changes the user merges themselves. Nothing here approves a PR or merges
past the queue.

Each agent definition names its model (`implementer` opus, `reviewer` and `ci-watcher` sonnet).
Do not pass `model` to `Agent`; the override would run them on this session's model, which costs
several times more and is not needed for their work.

## 1. Pick up

- Typing `/ticket <KEY>` names the session `<KEY> <summary>` through the `UserPromptSubmit` hook in
  `.claude/settings.json` (`.claude/hooks/ticket-session-title.sh`). The hook sees only the
  typed prompt, so when the skill starts some other way, ask the user to run `/rename <KEY>`;
  nothing in the session can rename it.
- Read the issue with comments and attachments (images through the REST API), and save it once
  for every agent: `<scratchpad>/<KEY>/issue.json` (`/rest/api/3/issue/<KEY>?expand=renderedFields`,
  comments included) and each attachment beside it under its file name. Every agent gets this
  absolute path and reads the issue from it instead of from Jira. Before each review round, fetch
  the comments again and refresh the folder when a new one has come in: a tester's comment can
  change the ask mid-ticket. Under `/build`, the piece's design file goes in the same folder
  (`.claude/skills/build/SKILL.md` step 3).
- Move it to In Progress unless it is in Testing In Progress.
- Note whether it reports a bug, asks for something new, or both; that picks the review angles
  in step 4. If it is a sub-task, look at its parent: when this is the last open sub-task, the
  parent's key goes in the PR title too, or the deploy leaves the story In Progress.
- If the cause is not obvious, find it once yourself, with evidence (dev data, logs, the code),
  before handing over. Do not send an open "investigate and fix" to the implementer.
- Anything only the user can unblock (a decision, a secret, a setting, production access): ask
  now, in one batch, with `AskUserQuestion`. Every question to the user in this skill goes through
  it, never inside a report: a question in prose goes unanswered (KOE-1372, two rounds).

## 2. Plan

Start `implementer` in the background with `isolation: "worktree"`. Give it the key, the branch
name (`koe-<n>-<slug>`), the cause and how it was established, and what is already verified, and
ask for its plan first. Before it reports, it commits the failing test on its branch: the agent's
worktree is removed when it stops with nothing changed, and a plan report is not a change (KOE-1532
lost its worktree that way; the resume refused every command). It answers before its first edit to
application code with:

- the cause, confirmed or corrected;
- every place that reads or decides the same thing, with the `git grep` it ran and its output,
  each marked as changing or not, and why;
- the approach in a few sentences, naming any stored shape or shared rule it changes;
- the test that will fail without the change, committed, with its failing output;
- where each new piece goes (module and folder, and why it owns it), by "Library Organization" in
  `AGENTS.md`;
- the guide pages `npm run docs-coverage -- <files>` names for the files it will change, and the
  developer docs that state what it changes, each marked as updating or not.

The plan is written to stand on its own: if the worktree is gone anyway, start a new implementer
with the approved plan in its prompt rather than resuming the old one.

Check the reader list against the code yourself; one reader missed here costs a review round
later (#1507 found three, one per round). When the plan changes a shared rule, a flag or a stored
shape, run `reviewer` with `root-cause` and `rule-readers` on the plan (give them the plan text
and the key instead of a PR number) before any code exists. When it adds a module, a table
access or a stored shape, add `architecture`: a file in the wrong place is cheapest to move before
it is written. When it adds a module, a stored field, a new option or abstraction, or touches more
files than the cause needs, add `complexity`: a layer is cheapest to drop before it exists.

Skip the plan when the change has one reader and nothing to choose, and say so in the handover.

## 3. Implement

Send the approved plan, with any corrections, to the same implementer through `SendMessage`.
It opens the PR as a draft. Wait for its report: the PR URL and the failing-test evidence.

## 4. Review and CI, in parallel

In one message, start in the background:

- `ci-watcher` with the PR number.
- `reviewer` once per angle, each with the PR number, the key, the issue folder and its angle. Choose the angles
  the change calls for: `tests`, `complexity` and `docs` always; `root-cause` when the issue reports a bug,
  `scope` when it asks for something new (both when it does both); `architecture` when the PR
  adds, moves or splits a file, module, table access or import between folders, or changes a
  stored shape or API field; `rule-readers` when a shared rule, flag or helper changes; `clock`
  when dates, times or fixtures change; `conventions` when new files or modules appear.

For `docs`, run `npm run docs-coverage -- $(gh pr diff <pr> --name-only)` in the shared checkout
(it only reads `docs/` and the file list, nothing is checked out) and give the reviewer its output.

Do not pass reviewers the implementer's report, in any round: they judge the change by what it
does.

After every push of the implementer, before the round starts, and again whenever a round seems
to stall, check `gh pr view <pr> --json mergeable,mergeStateStatus`. The implementer does not
check it, and the ci-watcher reads it only once. Right after a push GitHub answers `UNKNOWN` for
a while: ask again until it is not, in one background command of about two minutes, before
deciding:

```sh
for i in $(seq 24); do
  m=$(gh pr view <pr> --json mergeable -q .mergeable)
  [ "$m" != UNKNOWN ] && break
  sleep 5
done; echo "$m"
```

Still `UNKNOWN` after that: start the round anyway. If the branch does conflict, it gets no run,
and the ci-watcher reports a run that never appears. A branch that conflicts with `main` gets no
CI run, so nothing will ever report: send the implementer straight back to rebase onto `origin/main`
and push with `--force-with-lease` (resolved by meaning, not only text, when the conflicting
change on main touches the same rule), then
start the round. `main` moves while a ticket is open, so expect this on any PR that lives through
several rounds (#1520 stalled on it after #1519 landed).

## 5. Feedback

When all have reported:

- Drop findings without a concrete scenario, merge duplicates, and sort by severity.
- Check that each finding is reachable before it goes anywhere: follow the reviewer's path from
  the entry point yourself and find the writer or UI action that produces the triggering state
  (`git grep` for the writers; dev data when the state is about stored rows). A scenario only
  theory reaches is dropped, and a `plausible` one is settled first, not passed on. A very
  unlikely one becomes a note for the report, not work for the implementer and not a follow-up
  question. Privacy and access control are exempt: a way to expose personal data or act outside
  a role is a finding however unlikely the path (`reviewer.md`, "A finding").
- When a finding asks for a guard, fallback or option and `complexity` says the state cannot
  happen, the reachability check above decides; do not send both to the implementer.
- Findings that belong to `main` (a test failing there too, a clock failure, a Sonar profile
  change): not the implementer's. Fix them in a separate PR without an issue key, or tell the
  user if the decision is theirs.
- Every open Sonar issue on the PR is a finding for the implementer, also when the gate is OK.
  The gate checks ratings, duplication and hotspots, not the issue count, so a PR with new code
  smells passes it (#1450 did with 8). Only an issue on a line the PR did not touch, or one from
  a rule SonarCloud just added, belongs elsewhere.
- Stale content in a file the PR touches is the implementer's, in the same PR, also when it
  predates the PR: an old name, a wrong edge in a graph, a comment or README line that describes
  what the code no longer does. So is a small improvement to code the PR touches. "Belongs to
  `main`" covers only files the PR does not touch, or changes that would widen the PR's subject
  (#1710 left a one-word graph fix for a separate PR; that was wrong).
- A real bug or a bigger improvement the review finds outside the issue's scope (it is in a file
  the PR does not touch, or fixing it would change a shared rule the issue does not ask about):
  not the implementer's. Bring it to the user with the evidence and ask with `AskUserQuestion`
  whether it gets its own issue. See "Follow-up issues" below.
- Send the rest to the implementer through `SendMessage` (its agent ID from step 2), as one
  package. Do not start a new implementer; its context is the point.

After its fix, run step 4 again with the CI watcher, the reviewers whose findings were addressed,
and `docs`, plus any angle the fix commits now call for by the rules in step 4, chosen from their
diff (`git diff <last reviewed commit>..origin/<branch>`): a fix that adds a file gets
`architecture` even when the first round did not. A reviewer that already ran on this PR is
resumed through `SendMessage` (its agent ID) with that commit range, not started again: it holds
the rules, the issue and the diff already, and checks its own findings against the fix and the
fix commits from its angle. An angle new to the PR starts a fresh reviewer. At most three feedback rounds by default. When
findings are still open after the third, stop and ask the user with `AskUserQuestion` whether to
continue, with what is open and how the rounds went; go
on only with their permission, for as many rounds as they allow.

## 6. Ready and report

The PR is marked ready as soon as the review is done and the last commit's CI run has started,
not when that run has finished. From that point CI is the gate: the merge queue runs the same
checks before anything lands, so a PR waiting for a green run only delays the merge.
Check from the source, not from the agents' reports:

- Every review finding is fixed, or answered with evidence, and no round is open.
- The Jira issue's comments say what the PR does now: when a round changed the approach or what
  the tester should try, there is a later comment saying so. If not, send the implementer back to
  add it.
- `gh pr view <pr> --json state,isDraft,headRefOid,mergeable`: `mergeable` is `MERGEABLE`
  (when it is `UNKNOWN`, ask again with the step 4 loop until it is not), the head is the
  implementer's last commit, and `gh pr checks <pr>` shows that commit's run started with
  nothing red.
- Every Sonar issue found so far was fixed or sorted to `main` or `user` in step 5.

When these hold, mark the PR ready: `gh pr ready <pr>`, and queue it: `gh pr merge <pr> --auto`.
That turns on auto-merge: the PR enters the merge queue once its required checks pass, and the
queue runs them again on top of `main` before it squashes; it never bypasses the queue (#1840).
Leave the merge to the user, and say which rule holds it, when the PR changes any of these
(`gh pr view <pr> --json files`):

- infrastructure: `template/**` or `aws/**` (IAM, tables, buckets, the stacks);
- data: `src/lambda/RunMigrationFunction/**`, or a stored shape the existing rows must be
  migrated to (the plan says so);
- `.github/workflows/**`;
- `.claude/**`.

Then keep watching: the `ci-watcher` for that commit still reports, and its findings (a red
check, the Sonar gate below `OK`, an open issue on `api/issues/search?componentKeys=koekalenteri_koekalenteri&pullRequest=<pr>&issueStatuses=OPEN,CONFIRMED`)
go to the implementer as in step 5. The PR stays ready and queued through that round: a red check
keeps it out of the queue and out of `main`. A Sonar issue the gate lets through does not, so the
PR may land before its fix; the fix then goes in a new PR from the same implementer.

Tell the user when the PR is ready: the PR, whether it is queued or which rule leaves its merge to
them, what was wrong and what changed, the review rounds and what they caught, the CI state at that moment, out-of-scope findings and the follow-up issues
created for them, the notes (unlikely paths left as they are, one line each), and anything open
or waiting on them. When the watched run finishes, report its result, the Sonar gate and issue
count in one line, or the feedback round it started.

## Follow-up issues

When the user approves an issue for something found while working on `<KEY>`:

1. Check the finding against the code yourself before writing it; a reviewer's trace is not proof.
   Ask the user about a follow-up only when step 5's reachability check found the path: a user
   can get there today, with the writer or the action that does it. A theoretical or very
   unlikely case goes in the report as a note and gets no issue, except on privacy and access
   control, where every way to expose personal data is worth an issue.
2. Search the open issues (`statusCategory != Done`) for one that already covers it. Read the
   candidates' descriptions and comments, not only the summaries. If one covers it, propose
   using that issue instead; if one is related, propose linking it.
3. Create the issue under the same epic as `<KEY>` unless another fits better, and say in the
   description that it was found while working on `<KEY>`, with the PR link.
4. Link it to `<KEY>` with "Relates" (the Atlassian MCP operation `createJiraIssueLink`: `discover`
   finds it and `executeWrite` runs it), and to any related issue from step 2.
5. Comment on `<KEY>`: one line per new issue, linked, saying what it is and that the PR does not
   change it. A tester reading `<KEY>` must find the follow-ups there, not only in this session.

## Rules

- No CI, test or Sonar housekeeping issues in Jira; those PRs carry no issue key.
- Production only with the user's permission, also for reading. The public trials (the calendar and a trial's
  public details, without signing in) may be read freely.
- Agents never merge, queue, enable auto-merge or push to main. Only the orchestrator queues, in
  step 6.
- A PR is a draft until step 6 says otherwise, and only the orchestrator marks it ready. A review
  finding that arrives after that, with the PR still open, takes it out of the queue and back into
  a draft until the fix is pushed, then step 6 runs again: `gh pr merge <pr> --disable-auto`; if
  `gh api graphql -f query='{repository(owner:"koekalenteri",name:"koekalenteri"){pullRequest(number:<pr>){id isInMergeQueue}}}'`
  says `isInMergeQueue`, `dequeuePullRequest` with that `id`; then `gh pr ready <pr> --undo`. A CI
  or Sonar finding does not, because the red check is the gate then.
- Before sending a follow-up to a PR, check it is still open; a merged PR gets a new one from
  `origin/main`.
- Each time you learn that a PR this session handled has merged (`gh pr view <pr> --json state`
  says `MERGED`), run `npm run pull-main-checkout`. The main checkout, the first entry of
  `git worktree list`, is where orchestrators and reviewers read and `git grep` files; one 18
  commits behind `main` reported an existing function as missing and sent a wrong finding to an
  implementer. The script runs `git pull --ff-only` there only when it is on `main` with a clean
  tree, and prints why it left it otherwise: another branch or uncommitted changes belong to the
  user or another session. `/build` step 8 gets the same pull from its removal script.
