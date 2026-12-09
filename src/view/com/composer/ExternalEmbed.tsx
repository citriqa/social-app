import {useMemo} from 'react'
import {type StyleProp, View, type ViewStyle} from 'react-native'
import {type UriString} from '@atproto/lex'
import {type DidString} from '@atproto/syntax'

import {cleanError} from '#/lib/strings/errors'
import {
  useIsModerationOptsSettled,
  useModerationOpts,
} from '#/state/preferences/moderation-opts'
import {
  useResolveGifQuery,
  useResolveLinkQuery,
} from '#/state/queries/resolve-link'
import {ExternalEmbedRemoveBtn} from '#/view/com/composer/ExternalEmbedRemoveBtn'
import {atoms as a, useTheme} from '#/alf'
import {getInertProps} from '#/components/Inert'
import {Loader} from '#/components/Loader'
import {
  ContentHider,
  InertContentProvider,
} from '#/components/moderation/ContentHider'
import {ModerationOptsGate} from '#/components/moderation/ModerationOptsGate'
import {AtCard} from '#/components/Post/Embed/AtCard'
import {getAtCardProvider} from '#/components/Post/Embed/AtCard/providers'
import {
  AtmosphereEmbed,
  getAtmosphereEmbedContent,
} from '#/components/Post/Embed/AtmosphereEmbed'
import {ExternalEmbed} from '#/components/Post/Embed/ExternalEmbed'
import {ModeratedFeedEmbed} from '#/components/Post/Embed/FeedEmbed'
import {JoinRequestEmbed} from '#/components/Post/Embed/JoinRequestEmbed'
import {ModeratedListEmbed} from '#/components/Post/Embed/ListEmbed'
import {moderateExternalCard} from '#/components/Post/Embed/moderateExternalCard'
import {StandardSiteEmbed} from '#/components/Post/Embed/StandardSiteEmbed'
import {isStandardSiteEmbed} from '#/components/Post/Embed/StandardSiteEmbed/utils'
import {Embed as StarterPackEmbed} from '#/components/StarterPack/StarterPackCard'
import {Text} from '#/components/Typography'
import {useAnalytics} from '#/analytics'
import {type Gif} from '#/features/gifPicker/types'

export const ExternalEmbedGif = ({
  onRemove,
  gif,
}: {
  onRemove: () => void
  gif: Gif
}) => {
  const t = useTheme()
  const {data, error} = useResolveGifQuery(gif)
  const linkInfo = useMemo(
    () =>
      data && {
        title: data.title ?? data.uri,
        uri: data.uri as UriString,
        description: data.description ?? '',
        thumb: data.thumb?.source.path as UriString | undefined,
      },
    [data],
  )

  const loadingStyle: ViewStyle = {
    aspectRatio: (() => {
      const dims = gif.media_formats.gif?.dims
      if (dims && dims[0] > 0 && dims[1] > 0) {
        return dims[0] / dims[1]
      }
      return 16 / 9 // Default aspect ratio
    })(),
    width: '100%',
  }

  return (
    <View style={[a.overflow_hidden, t.atoms.border_contrast_medium]}>
      {linkInfo ? (
        <View style={{pointerEvents: 'auto'}}>
          <ExternalEmbed link={linkInfo} hideAlt />
        </View>
      ) : error ? (
        <Container style={[a.align_start, a.p_md, a.gap_xs]}>
          <Text numberOfLines={1} style={t.atoms.text_contrast_high}>
            {gif.url}
          </Text>
          <Text numberOfLines={2} style={[{color: t.palette.negative_400}]}>
            {cleanError(error)}
          </Text>
        </Container>
      ) : (
        <Container style={loadingStyle}>
          <Loader size="xl" />
        </Container>
      )}
      <ExternalEmbedRemoveBtn onRemove={onRemove} />
    </View>
  )
}

export const ExternalEmbedLink = ({
  accountDid,
  uri,
  hasQuote,
  onRemove,
}: {
  /** The account whose view of the link to show. */
  accountDid: DidString
  uri: UriString
  hasQuote: boolean
  onRemove: () => void
}) => {
  const t = useTheme()
  const ax = useAnalytics()
  const atmosphereEnabled = ax.features.enabled(
    ax.features.PostAtmosphereEmbedEnable,
  )
  const moderationOpts = useModerationOpts()
  // Previews are moderated as the post will be, so they wait for the settings.
  const isModerationOptsSettled = useIsModerationOptsSettled()
  const {data, error} = useResolveLinkQuery(uri, {accountDid})
  const linkComponent = useMemo(() => {
    if (data) {
      if (data.type === 'external') {
        if (atmosphereEnabled) {
          // Matches what the feed renders once the post is published.
          const external = {
            uri,
            title: data.title || uri,
            description: data.description,
            thumb: data.thumb?.source.path as UriString | undefined,
            labels: data.view?.external?.labels,
          }
          const content = getAtmosphereEmbedContent({external, data: data.data})
          if (content) {
            return {
              hidable: true,
              node: (
                <AtmosphereEmbed
                  content={content}
                  external={external}
                  style={a.mt_0}
                />
              ),
            }
          }
        }
        const atProvider = getAtCardProvider(uri)
        if (
          (data.view && isStandardSiteEmbed(data.view.external)) ||
          atProvider
        ) {
          const Card = atProvider ? AtCard : StandardSiteEmbed
          const view = {
            ...data.view?.external,
            title: data.view?.external?.title || data.title || uri,
            uri,
            description: data.view?.external?.description || data.description,
            // prefer opengraph data to atproto record-derived image
            thumb: (data.thumb?.source.path || data.view?.external?.thumb) as
              UriString | undefined,
          }
          return {
            hidable: true,
            node: (
              <ModerationOptsGate>
                <ContentHider
                  modui={moderateExternalCard({
                    external: view,
                    moderationOpts,
                  })}>
                  <Card preview authorDid={data.authorDid} view={view} />
                </ContentHider>
              </ModerationOptsGate>
            ),
          }
        }
        return {
          hidable: false,
          node: (
            <ExternalEmbed
              link={{
                title: data.title || uri,
                uri,
                description: data.description,
                thumb: data.thumb?.source.path as UriString | undefined,
              }}
              hideAlt
            />
          ),
        }
      } else if (data.type === 'chat-invite') {
        return {
          hidable: false,
          node: <JoinRequestEmbed code={data.code} preview={data.view} />,
        }
      } else if (data.kind === 'feed') {
        return {
          hidable: true,
          node: (
            <ModeratedFeedEmbed
              embed={{
                type: 'feed',
                view: {
                  $type: 'app.bsky.feed.defs#generatorView',
                  ...data.view,
                },
              }}
            />
          ),
        }
      } else if (data.kind === 'list') {
        return {
          hidable: true,
          node: (
            <ModeratedListEmbed
              embed={{
                type: 'list',
                view: {
                  $type: 'app.bsky.graph.defs#listView',
                  ...data.view,
                },
              }}
            />
          ),
        }
      } else if (data.kind === 'starter-pack') {
        return {
          hidable: false,
          node: <StarterPackEmbed starterPack={data.view} />,
        }
      }
    }
  }, [data, uri, atmosphereEnabled, moderationOpts])

  if (data?.type === 'record' && hasQuote) {
    // This is not currently supported by the data model so don't preview it.
    return null
  }

  return (
    <View style={[a.mb_xl, a.overflow_hidden, t.atoms.border_contrast_medium]}>
      {linkComponent && isModerationOptsSettled ? (
        /*
         * The preview must not open what it shows. A preview that can be
         * hidden makes its content inert itself, so its "Show" control stays
         * reachable.
         */
        <View {...getInertProps(!linkComponent.hidable)}>
          <InertContentProvider>{linkComponent.node}</InertContentProvider>
        </View>
      ) : error ? (
        <Container style={[a.align_start, a.p_md, a.gap_xs]}>
          <Text numberOfLines={1} style={t.atoms.text_contrast_high}>
            {uri}
          </Text>
          <Text numberOfLines={2} style={[{color: t.palette.negative_400}]}>
            {cleanError(error)}
          </Text>
        </Container>
      ) : (
        <Container>
          <Loader size="xl" />
        </Container>
      )}
      <ExternalEmbedRemoveBtn onRemove={onRemove} />
    </View>
  )
}

function Container({
  style,
  children,
}: {
  style?: StyleProp<ViewStyle>
  children: React.ReactNode
}) {
  const t = useTheme()
  return (
    <View
      style={[
        a.rounded_sm,
        a.border,
        a.align_center,
        a.justify_center,
        a.py_5xl,
        t.atoms.bg_contrast_25,
        t.atoms.border_contrast_medium,
        style,
      ]}>
      {children}
    </View>
  )
}
