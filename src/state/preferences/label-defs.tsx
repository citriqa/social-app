import {createContext, useContext} from 'react'
import {type InterpretedLabelValueDefinition} from '@bsky/sdk/moderation'

import {type app} from '#/lexicons'
import {useLabelDefinitionsQuery} from '../queries/preferences'
import {useModerationOptsOverride} from './moderation-opts'

interface StateContext {
  labelDefs: Record<string, InterpretedLabelValueDefinition[]>
  labelers: app.bsky.labeler.defs.LabelerViewDetailed[]
}

const stateContext = createContext<StateContext>({
  labelDefs: {},
  labelers: [],
})
stateContext.displayName = 'LabelDefsStateContext'

export function Provider({children}: React.PropsWithChildren<{}>) {
  const state = useLabelDefinitionsQuery()
  return <stateContext.Provider value={state}>{children}</stateContext.Provider>
}

/**
 * The label definitions content is moderated with, and the labelers that
 * declare them: the current account's, or those of the account whose
 * moderation settings override them, such as the account posting from the
 * composer.
 */
export function useLabelDefinitions(): StateContext {
  const state = useContext(stateContext)
  const override = useModerationOptsOverride()
  if (override?.status === 'ready' && override.labelers) {
    return {
      labelDefs: override.value.labelDefs ?? {},
      labelers: override.labelers,
    }
  }
  return state
}
