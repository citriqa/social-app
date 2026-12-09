import {useLingui} from '@lingui/react/macro'

import {sanitizeHandle} from '#/lib/strings/handles'
import {useModerationOptsOverride} from '#/state/preferences/moderation-opts'
import {atoms as a} from '#/alf'
import * as Admonition from '#/components/Admonition'
import {LiveRegion} from '#/components/LiveRegion'
import {RetryAdmonition, useRetryableError} from '#/components/RetryAdmonition'

/**
 * Explains, once for the whole composer, why mention suggestions and previews
 * are missing when the posting account's moderation settings fail to load:
 * everything moderated with them is held back until they do. This is the one
 * place to retry: what is held back only says why (see `ModerationOptsGate`).
 */
export function PostingModerationOptsNotice({
  handle,
}: {
  /** The handle of the account posting. */
  handle: string
}) {
  const {t: l} = useLingui()
  const override = useModerationOptsOverride()
  const failure = useRetryableError({
    error: override?.status === 'error' ? override.error : undefined,
    isLoading: override?.status === 'loading',
    retry: () => {
      if (override?.status === 'error') {
        override.retry()
      }
    },
  })
  const isShown = failure.error != null
  const sanitizedHandle = sanitizeHandle(handle, '@')
  const message = isShown
    ? l`Couldn’t load the moderation settings of ${sanitizedHandle}, so mention suggestions and previews are hidden.`
    : ''
  return (
    <LiveRegion message={message}>
      {isShown && (
        <RetryAdmonition
          testID="composerModerationOptsRetry"
          retryLabel={l`Retry loading moderation settings`}
          onRetry={failure.onRetry}
          isRetrying={failure.isRetrying}
          style={[a.mt_2xs, a.mb_sm, a.mx_lg]}>
          <Admonition.Text>{message}</Admonition.Text>
        </RetryAdmonition>
      )}
    </LiveRegion>
  )
}
