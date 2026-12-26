import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { awsProblem, buildFrontend, LIMITS, main, readCommit, readOptions } from './amplify-build.mjs'
import { createThrowawayRepo } from './lib/throwaway-repo.mjs'

/** What the CLI says when the branch has a build already, as a deploy's log had it; the branch's ARN is left out. */
const REFUSED =
  'aws: [ERROR]: An error occurred (LimitExceededException) when calling the StartJob operation (reached max retries: 2): The requested branch main already have pending or running jobs'
const DENIED = 'An error occurred (AccessDeniedException) when calling the StartJob operation: not authorized'
const UNREADABLE = 'An error occurred (InternalFailureException) when calling the GetJob operation: try later'

const COMMIT = { revision: 'a'.repeat(40), version: '1.2.3' }
const NEWER = { revision: 'b'.repeat(40), version: '1.2.4' }

const ARGV = ['--app-id', 'app', '--branch', 'main']

const SECOND = 1000
const MINUTE = 60 * SECOND

/** What the command runner does on one call: answers with JSON, or fails as execFile does. */
const answers = (value) => async () => ({ stdout: JSON.stringify(value) })
const fails = (stderr) => async () => {
  throw Object.assign(new Error('Command failed'), { code: 254, signal: null, stderr: `\n${stderr}\n` })
}
const started = (jobId = '1525') => answers({ jobSummary: { jobId, status: 'PENDING' } })
const job = (status) => answers({ job: { summary: { status } } })

const START = 'amplify start-job --app-id app --branch-name main --job-type RELEASE --output json'
const GET = 'amplify get-job --app-id app --branch-name main --job-id 1525 --output json'

/**
 * Runs a build against the steps of each command, the last of which repeats, on a clock that only
 * the waits move. `error` is what the build failed with. A build still waiting after a day of that
 * clock would wait for ever, and fails.
 */
const build = async (steps, context = {}) => {
  let time = 0
  const run = vi.fn(async ([, command]) => {
    const list = steps[command]
    return (list.length > 1 ? list.shift() : list[0])()
  })
  const sleep = vi.fn(async (ms) => {
    time += ms
    if (time > 24 * 60 * MINUTE) throw new Error('the build waits for ever')
  })
  const onStarted = vi.fn()
  const { target } = readOptions(ARGV)
  const now = () => time
  const result = buildFrontend({
    ...LIMITS,
    commitToBuild: () => COMMIT,
    now,
    onStarted,
    run,
    sleep,
    target,
    ...context,
  })
  const error = await result.then(
    () => undefined,
    ({ message }) => message
  )
  return { calls: run.mock.calls.map(([args]) => args.join(' ')), error, onStarted, sleep, time }
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

describe('buildFrontend', () => {
  it('starts a job, waits for it to succeed and tells what it built', async () => {
    const result = await build({
      'get-job': [job('PENDING'), job('RUNNING'), job('SUCCEED')],
      'start-job': [started()],
    })

    expect(result).toMatchObject({ calls: [START, GET, GET, GET], error: undefined, time: 20 * SECOND })
    expect(result.onStarted).toHaveBeenCalledExactlyOnceWith(COMMIT)
  })

  it('waits for an earlier build to end and then starts its own', async () => {
    const result = await build({
      'get-job': [job('SUCCEED')],
      'start-job': [fails(REFUSED), fails(REFUSED), started()],
    })

    expect(result).toMatchObject({ calls: [START, START, START, GET], error: undefined, time: 20 * SECOND })
    expect(console.log).toHaveBeenCalledWith(`Waiting for an earlier build to end: ${REFUSED}`)
  })

  it('tells the commit read before the start that was accepted', async () => {
    const commitToBuild = vi.fn().mockReturnValueOnce(COMMIT).mockReturnValueOnce(NEWER)
    const result = await build(
      { 'get-job': [job('SUCCEED')], 'start-job': [fails(REFUSED), started()] },
      { commitToBuild }
    )

    expect(result.error).toBeUndefined()
    expect(commitToBuild).toHaveBeenCalledTimes(2)
    expect(result.onStarted).toHaveBeenCalledExactlyOnceWith(NEWER)
  })

  it('gives up on an earlier build that never ends', async () => {
    const result = await build({ 'start-job': [fails(REFUSED)] })

    expect(result.error).toBe(`Amplify still refused the build after 10 minutes: ${REFUSED}`)
    expect(result.time).toBe(10 * MINUTE)
    expect(result.calls).toEqual(Array.from({ length: 61 }, () => START))
    expect(result.onStarted).not.toHaveBeenCalled()
  })

  it('makes the last try at the limit, not an interval later', async () => {
    const result = await build({ 'start-job': [fails(REFUSED)] }, { startLimit: 25 * SECOND })

    expect(result).toMatchObject({ calls: [START, START, START, START], time: 25 * SECOND })
  })

  it.each([
    ['is refused for another reason', fails(DENIED), `Amplify did not start the build: ${DENIED}`],
    ['gives an empty id', started(''), 'Amplify answered the start without a job id'],
    ['gives a null id', started(null), 'Amplify answered the start without a job id'],
    ['gives no JSON', async () => ({ stdout: '' }), 'did not answer with JSON'],
  ])('fails at once when the start %s', async (_, step, message) => {
    const result = await build({ 'get-job': [fails(UNREADABLE)], 'start-job': [step] })

    expect(result.error).toContain(message)
    expect(result).toMatchObject({ calls: [START], time: 0 })
    expect(result.onStarted).not.toHaveBeenCalled()
  })

  it('fails when the status cannot be read for good', async () => {
    const result = await build({ 'get-job': [fails(UNREADABLE)], 'start-job': [started()] })

    expect(result.error).toBe(`The status of Amplify job 1525 could not be read in 5 tries: ${UNREADABLE}`)
    expect(result.calls).toEqual([START, GET, GET, GET, GET, GET])
  })

  it('counts only the status queries that fail in a row', async () => {
    const three = Array.from({ length: 3 }, () => fails(UNREADABLE))
    const result = await build({
      'get-job': [...three, fails(UNREADABLE), job('RUNNING'), ...three, answers({ job: {} }), job('SUCCEED')],
      'start-job': [started()],
    })

    expect(result.error).toBeUndefined()
    expect(result.calls).toEqual([START, ...Array.from({ length: 10 }, () => GET)])
    expect(console.log).toHaveBeenCalledWith('Job 1525: status query failed: the answer has no status')
  })

  it.each(['FAILED', 'CANCELLED'])('fails when the job ends as %s', async (status) => {
    const result = await build({ 'get-job': [job('RUNNING'), job(status)], 'start-job': [started()] })

    expect(result.error).toBe(`Amplify job 1525 ended as ${status}; see the Amplify console`)
    expect(result.calls).toEqual([START, GET, GET])
  })

  it('gives up on a build that never ends', async () => {
    const result = await build({ 'get-job': [job('RUNNING')], 'start-job': [started()] })

    expect(result).toMatchObject({ error: 'Amplify job 1525 did not end in 15 minutes', time: 15 * MINUTE })
  })
})

describe('awsProblem', () => {
  it.each([
    ['what the CLI said, on one line', { code: 254, signal: null, stderr: '\nrefused:\n  why\n' }, 'refused: why'],
    ['the exit code when it said nothing', { code: 1, signal: null, stderr: '' }, 'said nothing (1)'],
    ['the signal that stopped it', { code: null, signal: 'SIGTERM', stderr: '' }, 'said nothing (SIGTERM)'],
    ['why it did not start', { code: 'ENOENT' }, 'said nothing (ENOENT)'],
  ])('gives %s', (_, error, expected) => {
    expect(awsProblem(error)).toContain(expected)
  })
})

describe('readCommit', () => {
  it.each([
    { expected: '1.2.4', fetchBranch: true, name: "the branch's newest commit when it is fetched" },
    { expected: '1.2.3', fetchBranch: false, name: 'the checked-out commit when it is not' },
  ])('reads $name', ({ expected, fetchBranch }) => {
    const repo = createThrowawayRepo('amplify-build-', 'origin')
    try {
      const commitVersion = (version) => {
        writeFileSync(path.join(repo.dir, 'package.json'), JSON.stringify({ version }))
        repo.git('add', '.')
        repo.git('commit', '-qm', version)
        return repo.git('rev-parse', 'HEAD')
      }
      const revisions = { '1.2.3': commitVersion('1.2.3') }
      const clone = path.join(repo.base, 'clone')
      repo.git('clone', '-q', repo.dir, clone)
      revisions['1.2.4'] = commitVersion('1.2.4')

      const commit = readCommit((...args) => repo.git('-C', clone, ...args), { branch: 'main', fetchBranch })

      expect(commit).toEqual({ revision: revisions[expected], version: expected })
    } finally {
      repo.remove()
    }
  })
})

describe('readOptions', () => {
  it('reads the app and the branch, and fetches the branch only when asked to', () => {
    const options = { branch: 'main', fetchBranch: false, target: ['--app-id', 'app', '--branch-name', 'main'] }

    expect(readOptions(ARGV)).toEqual(options)
    expect(readOptions([...ARGV, '--fetch-branch'])).toEqual({ ...options, fetchBranch: true })
  })

  it.each([
    [['--app-id', '', '--branch', 'main'], '--app-id is missing or empty'],
    [['--app-id', 'app'], '--branch is missing or empty'],
  ])('refuses %j', (args, message) => {
    expect(() => readOptions(args)).toThrow(message)
  })
})

describe('main', () => {
  let repo
  beforeEach(() => {
    repo = createThrowawayRepo('amplify-build-')
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => repo.remove())

  /** Runs main with `aws` answering the start with `start`, and what it left in the output file. */
  const runMain = async (start, ...flags) => {
    const output = path.join(repo.base, 'output')
    writeFileSync(output, 'earlier=1\n')
    const execute = vi.fn(async (_file, [, command]) => (command === 'start-job' ? start() : job('SUCCEED')()))
    const git = vi.fn((command) =>
      command === 'show' ? JSON.stringify({ version: COMMIT.version }) : COMMIT.revision
    )
    const code = await main({ argv: [...ARGV, ...flags], env: { GITHUB_OUTPUT: output }, execute, git })
    return { code, execute, git, output: readFileSync(output, 'utf8') }
  }

  it('calls aws with a time limit and adds the outputs smoke reads', async () => {
    const { code, execute, output } = await runMain(started())

    expect(code).toBe(0)
    expect(output).toBe(`earlier=1\nrevision=${COMMIT.revision}\nversion=1.2.3\n`)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute).toHaveBeenNthCalledWith(1, 'aws', START.split(' '), { timeout: MINUTE })
    expect(execute).toHaveBeenNthCalledWith(2, 'aws', GET.split(' '), { timeout: MINUTE })
  })

  it('fetches the branch with --fetch-branch', async () => {
    const { code, git } = await runMain(started(), '--fetch-branch')

    expect(code).toBe(0)
    expect(git).toHaveBeenNthCalledWith(1, 'fetch', '--quiet', 'origin', 'main')
    expect(git).toHaveBeenNthCalledWith(2, 'rev-parse', 'FETCH_HEAD')
  })

  it('answers a failure with a non-zero exit code and an error line', async () => {
    const { code, output } = await runMain(fails(DENIED))

    expect(code).toBe(1)
    expect(output).toBe('earlier=1\n')
    expect(console.error).toHaveBeenCalledExactlyOnceWith(
      `::error::Frontend build failed: Amplify did not start the build: ${DENIED}`
    )
  })

  it('is what the script runs', () => {
    // Refused for its empty app id before anything is called.
    const script = path.join(import.meta.dirname, 'amplify-build.mjs')
    const { status, stderr } = spawnSync(process.execPath, [script, '--app-id', '', '--branch', 'main'], {
      cwd: repo.dir,
      encoding: 'utf8',
      env: repo.env,
    })

    expect(status).toBe(1)
    expect(stderr).toBe('::error::Frontend build failed: --app-id is missing or empty\n')
  })
})
