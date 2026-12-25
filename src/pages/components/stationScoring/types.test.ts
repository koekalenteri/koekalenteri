import type { ResultEdit } from './types'
import { withResultCode } from './types'

describe('withResultCode', () => {
  it.each(['1', '-'] as const)("leaves a handler's withdrawal as it is beside %s, unlike a judge's stop", (code) => {
    const withdrawn: ResultEdit = { retirement: { cause: 'handlerChoice' }, tasks: [] }

    expect(withResultCode(withdrawn, 'NOME-A', code)).toEqual({ ...withdrawn, resultCode: code })
  })
})
