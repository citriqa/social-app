import {AtUri} from '@atproto/syntax'

/**
 * Whether the record at `uri` is in the repo of `did`. Compares the URI's
 * host, since the rest of the URI is chosen by the record's author.
 */
export function isRecordOwner(uri: string, did: string | undefined) {
  return !!did && new AtUri(uri).host === did
}
