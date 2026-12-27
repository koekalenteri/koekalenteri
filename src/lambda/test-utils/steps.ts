// Held from the load of the module, so the steps go on also where a test fakes the timers.
const nextTurn = setImmediate
const aTurn = () => new Promise<void>((resolve) => nextTurn(resolve))

/**
 * Records the steps of a workflow in the order they finish. A mock calls `finish` with the name of its
 * step and waits for it. Each step takes longer than the one started after it, so one the workflow did
 * not wait for lands after its successor, or is missing.
 */
export const recordFinishedSteps = () => {
  const steps: string[] = []
  let turns = 100
  const finish = async (step: string) => {
    if (turns === 0) throw new Error('Too many steps to tell their order')
    for (let left = turns--; left > 0; left--) await aTurn()
    steps.push(step)
  }
  return { finish, steps }
}
