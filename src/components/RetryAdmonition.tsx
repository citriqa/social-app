import {useState} from 'react'
import {type StyleProp, type ViewStyle} from 'react-native'
import {Trans} from '@lingui/react/macro'

import {atoms as a} from '#/alf'
import * as Admonition from '#/components/Admonition'
import {ButtonText} from '#/components/Button'

/**
 * A warning that something couldn't be loaded, with a button to try again.
 * Keep it shown while retrying, so the button keeps focus, until the retry
 * succeeds; {@link useRetryableError} tells what to show meanwhile.
 */
export function RetryAdmonition({
  children,
  retryLabel,
  onRetry,
  isRetrying = false,
  testID,
  style,
}: {
  /** What couldn't be loaded, in `Admonition.Text`. */
  children: React.ReactNode
  /** The accessibility label of the retry button, naming what it retries. */
  retryLabel: string
  onRetry: () => void
  /** A retry is under way; the button waits for it. */
  isRetrying?: boolean
  /** The retry button's test ID. */
  testID?: string
  style?: StyleProp<ViewStyle>
}) {
  return (
    <Admonition.Outer type="warning" style={style}>
      <Admonition.Row style={[a.align_center]}>
        <Admonition.Icon />
        <Admonition.Content>{children}</Admonition.Content>
        <Admonition.Button
          testID={testID}
          label={retryLabel}
          color="secondary"
          onPress={isRetrying ? undefined : onRetry}>
          <ButtonText>
            {isRetrying ? <Trans>Retrying…</Trans> : <Trans>Retry</Trans>}
          </ButtonText>
        </Admonition.Button>
      </Admonition.Row>
    </Admonition.Outer>
  )
}

/**
 * The failure a {@link RetryAdmonition} shows, with its retry. A read that has
 * nothing to show yet clears its error while it runs again, as TanStack Query
 * does, which would take the admonition and its focused button away; the
 * failure a retry started from is kept until the retry settles.
 */
export function useRetryableError<E>({
  error,
  isLoading,
  retry,
}: {
  /** The read's failure, if it failed. */
  error: E | null | undefined
  /** The read is running. */
  isLoading: boolean
  retry: () => void
}): {
  /** The failure to show, if any. */
  error: E | undefined
  /** For `RetryAdmonition`'s `isRetrying`. */
  isRetrying: boolean
  /** For `RetryAdmonition`'s `onRetry`. */
  onRetry: () => void
} {
  const [retried, setRetried] = useState<{error: E}>()
  if (retried && !isLoading && error !== retried.error) {
    setRetried(undefined)
  }
  return {
    error: retried ? retried.error : (error ?? undefined),
    isRetrying: !!retried,
    onRetry: () => {
      if (error != null) {
        setRetried({error})
        retry()
      }
    },
  }
}
