import {useMemo} from 'react'
import {View} from 'react-native'
import {type DidString} from '@atproto/syntax'

import {createEmbedViewRecordFromPost} from '#/state/queries/postgate/util'
import {useResolveLinkQuery} from '#/state/queries/resolve-link'
import {atoms as a, useTheme} from '#/alf'
import {QuoteEmbed} from '#/components/Post/Embed'

export function LazyQuoteEmbed({
  uri,
  accountDid,
  linkDisabled,
}: {
  uri: string
  /** Resolve the post as this signed-in account rather than the current one. */
  accountDid?: DidString
  linkDisabled?: boolean
}) {
  const t = useTheme()
  const {data} = useResolveLinkQuery(uri, {accountDid})

  const view = useMemo(() => {
    if (!data || data.type !== 'record' || data.kind !== 'post') return
    return createEmbedViewRecordFromPost(data.view)
  }, [data])

  return view ? (
    <QuoteEmbed
      embed={{
        type: 'post',
        view,
      }}
      linkDisabled={linkDisabled}
    />
  ) : (
    <View
      style={[
        a.w_full,
        a.rounded_md,
        t.atoms.bg_contrast_25,
        {
          height: 68,
        },
      ]}
    />
  )
}
