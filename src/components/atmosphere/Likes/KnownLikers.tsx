import {View} from 'react-native'

import {useModerationOpts} from '#/state/preferences/moderation-opts'
import {isActorHidden} from '#/components/atmosphere/moderation'
import {AvatarStack} from '#/components/AvatarStack'
import {useViewerAccountDid} from '#/features/actAsOtherAccount/ViewerAccount'
import {type app} from '#/lexicons'

type Profile = app.bsky.actor.defs.ProfileViewBasic

/**
 * Avatars of up to three people the viewer follows who liked something,
 * leaving out the viewer and moderated actors.
 */
export function KnownLikers({
  view,
  leadingProfiles = [],
}: {
  view: {viewer?: {knownLikers?: Profile[]}}
  /**
   * Already moderated, shown ahead of the view's `knownLikers`, e.g. related
   * activity from the same stretch of timeline.
   */
  leadingProfiles?: Profile[]
}) {
  const moderationOpts = useModerationOpts()
  const viewerDid = useViewerAccountDid()

  const seen = new Set<string>()
  const profiles = [
    ...leadingProfiles,
    ...(view.viewer?.knownLikers ?? []).filter(
      profile => moderationOpts && !isActorHidden(profile, moderationOpts),
    ),
  ].filter(profile => {
    if (profile.did === viewerDid || seen.has(profile.did)) {
      return false
    }
    seen.add(profile.did)
    return true
  })
  if (profiles.length === 0) return null

  return (
    <View accessible={false} pointerEvents="none">
      <AvatarStack profiles={profiles.slice(0, 3)} size={20} overlap={6} />
    </View>
  )
}
