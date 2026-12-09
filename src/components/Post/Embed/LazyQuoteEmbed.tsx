import {useMemo} from 'react'

import {useIsModerationOptsSettled} from '#/state/preferences/moderation-opts'
import {createEmbedViewRecordFromPost} from '#/state/queries/postgate/util'
import {useResolveLinkQuery} from '#/state/queries/resolve-link'
import {ModerationPlaceholder} from '#/components/moderation/ModerationOptsGate'
import {QuoteEmbed} from '#/components/Post/Embed'
import {useViewerAccountDid} from '#/features/actAsOtherAccount/ViewerAccount'

/**
 * A quote of the post at `uri`, as the account the content here is read as
 * sees it (see `ViewerAccountProvider`), such as the account posting in the
 * composer.
 */
export function LazyQuoteEmbed({
  uri,
  linkDisabled,
}: {
  uri: string
  linkDisabled?: boolean
}) {
  const accountDid = useViewerAccountDid()
  const {data} = useResolveLinkQuery(uri, {accountDid})
  // The quote is moderated, so it waits for the settings.
  const isModerationOptsSettled = useIsModerationOptsSettled()

  const view = useMemo(() => {
    if (!data || data.type !== 'record' || data.kind !== 'post') return
    return createEmbedViewRecordFromPost(data.view)
  }, [data])

  return view && isModerationOptsSettled ? (
    <QuoteEmbed
      embed={{
        type: 'post',
        view,
      }}
      linkDisabled={linkDisabled}
    />
  ) : (
    <ModerationPlaceholder />
  )
}
