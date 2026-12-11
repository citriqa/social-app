import {isRecordOwner} from './isRecordOwner'

describe('isRecordOwner', () => {
  it('owns a record in its own repo', () => {
    expect(
      isRecordOwner('at://did:plc:alice/app.bsky.feed.post/1', 'did:plc:alice'),
    ).toBe(true)
  })

  it('does not own a record whose URI only contains its DID', () => {
    expect(
      isRecordOwner(
        'at://did:plc:alicebot/app.bsky.feed.post/1',
        'did:plc:alice',
      ),
    ).toBe(false)
    expect(
      isRecordOwner(
        'at://did:plc:bob/app.bsky.feed.post/did:plc:alice',
        'did:plc:alice',
      ),
    ).toBe(false)
  })

  it('owns nothing without a DID', () => {
    expect(
      isRecordOwner('at://did:plc:alice/app.bsky.feed.post/1', undefined),
    ).toBe(false)
  })
})
