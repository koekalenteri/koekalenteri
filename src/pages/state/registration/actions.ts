import type { ConfirmedEvent, Registration, RegistrationPatchRequest } from '@/types'
import { useAtomValue } from 'jotai'
import { useSnackbar } from 'notistack'
import { useTranslation } from 'react-i18next'
import { APIError } from '@/api/http'
import { getRegistration, patchRegistration, postRegistration } from '@/api/registration'
import { createPatchOperations } from '@/lib/patch'
import {
  getRegistrationEmails,
  PUBLIC_REGISTRATION_OPERATION_FIELDS,
  withRegistrationOverrides,
} from '@/lib/registration'
import { isObject } from '@/lib/utils'
import { validIdTokenAtom } from '../user/derivedAtoms'
import { showRegistrationSaveConflict } from './registrationSaveError'

const publicRegistrationOperationData = (registration: Registration): Partial<Registration> => {
  const result: Partial<Registration> = {}
  for (const field of PUBLIC_REGISTRATION_OPERATION_FIELDS) {
    if (Object.hasOwn(registration, field)) Object.assign(result, { [field]: registration[field] })
  }
  return result
}

const registrationPatch = (saved: Registration, edited: Registration): RegistrationPatchRequest => ({
  eventId: edited.eventId,
  id: edited.id,
  operations: createPatchOperations(publicRegistrationOperationData(saved), publicRegistrationOperationData(edited)),
})

export function useRegistrationActions() {
  const { t } = useTranslation()
  const { enqueueSnackbar } = useSnackbar()
  // Logged in, the participant's own name goes on the audit rows (KOE-1418).
  const idToken = useAtomValue(validIdTokenAtom)

  return {
    cancel: async (reg: Registration, reason: string) => {
      const saved = await patchRegistration(
        registrationPatch(reg, { ...reg, cancelled: true, cancelReason: reason }),
        reg.editToken,
        idToken
      )
      enqueueSnackbar(t('registration.cancelDialog.done'), { variant: 'info' })
      return saved
    },

    confirm: async (reg: Registration, event: ConfirmedEvent) => {
      const mod = { ...reg, confirmed: true }
      let saved: Registration
      try {
        saved = await patchRegistration(registrationPatch(reg, mod), reg.editToken, idToken)
      } catch (error) {
        if (error instanceof APIError && error.status === 304) {
          saved = mod
        } else if (error instanceof APIError && isObject(error.body) && error.body.error === 'placeNotHeld') {
          // The place went after the page was read (KOE-1791): the entry as it stands is what to show.
          enqueueSnackbar(t('registration.notifications.placeNotHeld'), { variant: 'info' })
          return getRegistration(reg.eventId, reg.id, reg.editToken)
        } else if (showRegistrationSaveConflict(error, { enqueueSnackbar, event, registration: reg, t })) {
          return undefined
        } else {
          throw error
        }
      }
      enqueueSnackbar(t('registration.confirmDialog.done'), { variant: 'info' })
      return saved
    },

    invitationRead: async (reg: Registration) => {
      if (reg.invitationRead) return reg
      const mod = { ...reg, invitationRead: true }
      const saved = await patchRegistration(registrationPatch(reg, mod), reg.editToken, idToken)
      return saved
    },

    reload: async ({ editToken, eventId, id }: Pick<Registration, 'editToken' | 'eventId' | 'id'>) =>
      getRegistration(eventId, id, editToken),

    save: async (reg: Registration, event: ConfirmedEvent, savedRegistration?: Registration | null) => {
      const regWithOverrides = withRegistrationOverrides(reg)
      let saved: Registration
      try {
        if (savedRegistration) {
          saved = await patchRegistration(
            registrationPatch(savedRegistration, regWithOverrides),
            savedRegistration.editToken,
            idToken
          )
        } else {
          const { editToken: _editToken, ...request } = regWithOverrides
          saved = await postRegistration(request, idToken)
        }
      } catch (error) {
        if (error instanceof APIError && error.status === 304) {
          saved = regWithOverrides
        } else if (showRegistrationSaveConflict(error, { enqueueSnackbar, event, registration: reg, t })) {
          return undefined
        } else {
          throw error
        }
      }
      const emails = getRegistrationEmails(saved)
      // The saved entry is paid when its picture says money stands for it, in full or in part.
      if (saved.payment?.standing) {
        enqueueSnackbar(
          t(reg.id ? 'registration.modified' : 'registration.saved', {
            count: emails.length,
            to: emails.join('\n'),
          }),
          { style: { overflowWrap: 'break-word', whiteSpace: 'pre-line' }, variant: 'success' }
        )
      }
      return saved
    },
  }
}
