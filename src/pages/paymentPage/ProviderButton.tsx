import type { Provider } from '../../types'
import { useState } from 'react'
import { ParameterInput } from './ParameterInput'

import './ProviderButton.css'

interface Props {
  readonly provider: Provider
  /** Called as the payer leaves for the provider's page. */
  readonly onLeave: () => void
}

export const ProviderButton = ({ onLeave, provider }: Props) => {
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = () => {
    setSubmitting(true)
    onLeave()
  }

  return (
    <form method="POST" action={provider.url} onSubmit={handleSubmit}>
      {provider.parameters.map(({ name, value }) => (
        <ParameterInput key={provider.id + name} name={name} value={value} />
      ))}
      <button type="submit" className="provider-button" disabled={submitting} aria-busy={submitting}>
        <img src={provider.svg} alt={provider.name} />
      </button>
    </form>
  )
}
