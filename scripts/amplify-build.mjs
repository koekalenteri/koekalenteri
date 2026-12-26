#!/usr/bin/env node
// Starts release.yml's frontend build in Amplify and waits for it to succeed.
//
//   node scripts/amplify-build.mjs --app-id <id> --branch <branch> [--fetch-branch]
//
// Amplify runs one build of a branch at a time and refuses to start another beside it. A cancelled
// run leaves its Amplify build running, so the next one can meet it: a start refused for that is
// tried again until the earlier build has ended. The refusal is the only sign of an earlier build
// read here, because the deploy role (aws/github-deploy-role.yaml) may not list the jobs. The
// earlier build is never waited for in place of our own: which commit it cloned is not known here.
// Every wait has a limit, and every failure ends the run with a message.
//
// `revision` and `version`, the commit Amplify is asked to build and its package.json version, are
// written to $GITHUB_OUTPUT when the build has started. They are the checkout's, or, with
// --fetch-branch, those of the newest commit on the branch, read again before each try: on dev, main
// may move on during the wait, and Amplify clones what is there when the build starts.

import { execFile, execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const COMMAND_TIMEOUT_MS = 60_000
/** Status queries that may fail in a row before the wait gives up. */
const STATUS_ATTEMPTS = 5
/**
 * How long an earlier build and our own may take, and the wait between two calls. A build takes 2 to
 * 3 minutes in every environment. The job's timeout-minutes in release.yml is above the two limits
 * together: keep it there when changing them.
 */
export const LIMITS = { buildLimit: 15 * 60_000, interval: 10_000, startLimit: 10 * 60_000 }

/**
 * What a failed AWS CLI call said, on one line. `error` is execFile's: `stderr` is the CLI's own
 * message, `code` its exit code or the reason it did not start, `signal` what stopped it.
 */
export function awsProblem(error) {
  const said = error.stderr?.trim().replaceAll(/\s+/g, ' ')
  return said || `the AWS CLI said nothing (${error.signal ?? error.code})`
}

/** An AWS CLI call's JSON answer. `run` takes the arguments and resolves to `{ stdout }`. */
async function callAws(run, ...args) {
  let stdout
  try {
    ;({ stdout } = await run([...args, '--output', 'json']))
  } catch (error) {
    throw new Error(awsProblem(error))
  }
  try {
    return JSON.parse(stdout)
  } catch {
    throw new Error('the AWS CLI did not answer with JSON')
  }
}

/** The commit Amplify would build now, and its version. `git` returns a command's trimmed output. */
export function readCommit(git, { branch, fetchBranch }) {
  if (fetchBranch) git('fetch', '--quiet', 'origin', branch)
  const revision = git('rev-parse', fetchBranch ? 'FETCH_HEAD' : 'HEAD')
  const { version } = JSON.parse(git('show', `${revision}:package.json`))
  return { revision, version }
}

const isBuildRunning = (error) => error.message.includes('(LimitExceededException)')

const minutes = (ms) => `${Number((ms / 60_000).toFixed(1))} minutes`

/** Sleeps for the interval, but not past the deadline, so that the last try is made at the limit. */
const pause = ({ interval, now, sleep }, deadline) => sleep(Math.max(0, Math.min(interval, deadline - now())))

/** Starts a build, waiting for an earlier one of the branch to end. Returns the job and its commit. */
async function startBuild(context, deadline) {
  const { commitToBuild, now, run, startLimit, target } = context
  const commit = commitToBuild()
  let answer
  try {
    answer = await callAws(run, 'amplify', 'start-job', ...target, '--job-type', 'RELEASE')
  } catch (error) {
    if (!isBuildRunning(error)) throw new Error(`Amplify did not start the build: ${error.message}`)
    if (now() >= deadline) {
      throw new Error(`Amplify still refused the build after ${minutes(startLimit)}: ${error.message}`)
    }
    console.log(`Waiting for an earlier build to end: ${error.message}`)
    await pause(context, deadline)
    return startBuild(context, deadline)
  }
  const jobId = answer?.jobSummary?.jobId
  if (typeof jobId !== 'string' || jobId === '') throw new Error('Amplify answered the start without a job id')
  return { commit, jobId }
}

/** The status of the job, or the problem when the query did not give one. */
async function readStatus({ run, target }, jobId) {
  try {
    const answer = await callAws(run, 'amplify', 'get-job', ...target, '--job-id', jobId)
    const status = answer?.job?.summary?.status
    return typeof status === 'string' ? { status } : { problem: 'the answer has no status' }
  } catch (error) {
    return { problem: error.message }
  }
}

/** Waits until the job has succeeded; `failures` counts the status queries that failed in a row. */
async function waitForBuild(context, jobId, deadline, failures = 0) {
  const { problem, status } = await readStatus(context, jobId)
  console.log(problem ? `Job ${jobId}: status query failed: ${problem}` : `Job ${jobId}: ${status}`)
  if (status === 'SUCCEED') return
  if (status === 'FAILED' || status === 'CANCELLED') {
    throw new Error(`Amplify job ${jobId} ended as ${status}; see the Amplify console`)
  }
  const failed = problem ? failures + 1 : 0
  if (failed >= STATUS_ATTEMPTS) {
    throw new Error(`The status of Amplify job ${jobId} could not be read in ${failed} tries: ${problem}`)
  }
  if (context.now() >= deadline) {
    throw new Error(`Amplify job ${jobId} did not end in ${minutes(context.buildLimit)}`)
  }
  await pause(context, deadline)
  await waitForBuild(context, jobId, deadline, failed)
}

/**
 * Starts the build of `target` (the CLI's app and branch arguments) and waits for it to succeed.
 * `run` makes an AWS CLI call, `commitToBuild` reads the commit, and `onStarted` gets it when the
 * build has started. `now` and `sleep` are the clock; the limits and the interval are milliseconds.
 */
export async function buildFrontend(context) {
  const { commit, jobId } = await startBuild(context, context.now() + context.startLimit)
  console.log(`Amplify job ${jobId} started: ${commit.version}, ${commit.revision}`)
  context.onStarted(commit)
  await waitForBuild(context, jobId, context.now() + context.buildLimit)
}

/** A required option; an empty one is a secret or a variable that was never set. */
const required = (values, name) => {
  if (!values[name]) throw new Error(`--${name} is missing or empty`)
  return values[name]
}

/** The command line's options. */
export function readOptions(args) {
  const { values } = parseArgs({
    args,
    options: {
      'app-id': { type: 'string' },
      branch: { type: 'string' },
      'fetch-branch': { default: false, type: 'boolean' },
    },
  })
  const branch = required(values, 'branch')
  return {
    branch,
    fetchBranch: values['fetch-branch'],
    target: ['--app-id', required(values, 'app-id'), '--branch-name', branch],
  }
}

/** The step's outputs, as the lines of $GITHUB_OUTPUT. */
const outputLines = ({ revision, version }) => `revision=${revision}\nversion=${version}\n`

const runGit = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: COMMAND_TIMEOUT_MS }).trim()

/** Runs the command line and returns its exit code. */
export async function main({ argv, env, execute = promisify(execFile), git = runGit }) {
  try {
    const options = readOptions(argv)
    await buildFrontend({
      ...LIMITS,
      commitToBuild: () => readCommit(git, options),
      now: Date.now,
      onStarted: (commit) => {
        if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, outputLines(commit))
      },
      run: (args) => execute('aws', args, { timeout: COMMAND_TIMEOUT_MS }),
      sleep: delay,
      target: options.target,
    })
    return 0
  } catch (error) {
    console.error(`::error::Frontend build failed: ${error.message}`)
    return 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = await main({ argv: process.argv.slice(2), env: process.env })
}
