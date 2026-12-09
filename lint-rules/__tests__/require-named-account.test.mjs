import {createRequire} from 'node:module'
import {describe, it} from 'node:test'

import {RuleTester} from 'oxlint/plugins-dev'

const require = createRequire(import.meta.url)
const requireNamedAccount = require('../require-named-account')

RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({
  eslintCompat: true,
  languageOptions: {
    parserOptions: {
      lang: 'tsx',
    },
  },
})

const options = [
  {
    implicitImports: [
      {source: '#/state/session', names: ['useAppviewClient']},
      {source: '#/state/queries/profile', names: ['useProfileQuery']},
      {source: '#/state/queries/post', names: ['usePostQuery']},
    ],
    hooksTakingAccount: ['useResolveLinkQuery'],
  },
]
const filename = '/repo/src/view/com/composer/Composer.tsx'

function valid(code, extra = {}) {
  return {code, options, filename, ...extra}
}
function invalid(code, errors = 1, extra = {}) {
  return {code, options, filename, errors, ...extra}
}

ruleTester.run('require-named-account', requireNamedAccount, {
  valid: [
    valid(`import {useSession, useGetAccountClients} from '#/state/session'`),
    valid(`const {hasSession, accounts} = useSession()`),
    valid(`const session = useSession(); session.hasSession`),
    valid(`useResolveLinkQuery(url, {accountDid})`),
    valid(`useResolveLinkQuery(url, {accountDid: postingAccount.did})`),
    valid(`useResolveLinkQuery(url, {...opts, accountDid})`),
    valid(`import * as Toast from '#/components/Toast'`),
    valid(`export {useSession} from '#/state/session'`),
    valid(`import {useAppviewClient} from '#/state/session'`, {
      filename: '/repo/src/view/com/composer/Composer.test.tsx',
    }),
  ],
  invalid: [
    invalid(`import {useAppviewClient} from '#/state/session'`),
    invalid(`import {useAppviewClient as useClient} from '#/state/session'`),
    // Re-exported elsewhere under the same name.
    invalid(`import {useAppviewClient} from '#/lib/somewhere'`),
    invalid(`import {useProfileQuery} from '#/state/queries/profile'`),
    invalid(`import {usePostQuery} from '#/state/queries/post'`),
    invalid(`import * as session from '#/state/session'`),
    invalid(`import * as session from '#/state/session/index'`),
    invalid(`import * as session from '../../../state/session'`),
    invalid(`import * as profile from '#/state/queries/profile'`),
    invalid(`export * from '#/state/session'`),
    invalid(`export {useAppviewClient} from '#/state/session'`),
    invalid(`export {useAppviewClient as useClient} from '#/state/session'`),
    invalid(`const m = await import('#/state/session')`),
    invalid(`const m = require('#/state/session')`),
    invalid(`anything.useAppviewClient()`),
    invalid(`useResolveLinkQuery(url)`),
    invalid(`useResolveLinkQuery(url, {})`),
    invalid(`useResolveLinkQuery(url, opts)`),
    invalid(`useResolveLinkQuery(url, {...opts})`),
    invalid(`useResolveLinkQuery(url, {accountDid, ...opts})`),
    invalid(`useResolveLinkQuery(url, {accountDid: undefined})`),
    invalid(`useResolveLinkQuery(url, {accountDid: void 0})`),
    invalid(`queries.useResolveLinkQuery(url)`),
    invalid(
      `
      import {useResolveLinkQuery as useLink} from '#/state/queries/resolve-link'
      useLink(url)
      `,
    ),
    invalid(`const {currentAccount} = useSession()`),
    invalid(`const {currentAccount: me} = useSession()`),
    invalid(`const {...session} = useSession()`),
    invalid(`useSession().currentAccount`),
    invalid(`const session = useSession(); session.currentAccount`),
    invalid(`const session = useSession(); const {currentAccount} = session`),
    invalid(
      `
      import {useSession as useS} from '#/state/session'
      const {currentAccount} = useS()
      `,
    ),
  ],
})

const cacheWriteOptions = [
  {...options[0], currentAccountCacheWrites: ['precacheList']},
]

ruleTester.run(
  'require-named-account: current account cache writes',
  requireNamedAccount,
  {
    valid: [
      {
        code: `import {listQueryKey} from '#/state/queries/list'`,
        options: cacheWriteOptions,
        filename,
      },
    ],
    invalid: [
      {
        code: `
      import {precacheList} from '#/state/queries/feed'
      precacheList(queryClient, view)
      `,
        options: cacheWriteOptions,
        filename,
        errors: 1,
      },
      {
        code: `
      import {precacheList as precache} from '#/state/queries/feed'
      precache(queryClient, view)
      `,
        options: cacheWriteOptions,
        filename,
        errors: 1,
      },
      {
        code: `feed.precacheList(queryClient, view)`,
        options: cacheWriteOptions,
        filename,
        errors: 1,
      },
    ],
  },
)

/*
 * Shared components the composer also renders as the account posting: reads
 * and writes as the current account are allowed where an enclosing function
 * checks which account the content is shown as.
 */
const sharedOptions = [
  {
    ...cacheWriteOptions[0],
    viewerHooks: ['useOtherViewerAccountDid', 'useViewerAccountDid'],
  },
]
const sharedFilename = '/repo/src/components/ListCard.tsx'

function sharedValid(code) {
  return {code, options: sharedOptions, filename: sharedFilename}
}
function sharedInvalid(code, errors = 1) {
  return {code, options: sharedOptions, filename: sharedFilename, errors}
}

ruleTester.run(
  'require-named-account: shared components',
  requireNamedAccount,
  {
    valid: [
      // Importing is fine: what matters is where it is used.
      sharedValid(`import {useProfileQuery} from '#/state/queries/profile'`),
      sharedValid(`
      import {precacheList} from '#/state/queries/feed'
      function Link({view}) {
        const queryClient = useQueryClient()
        const other = useOtherViewerAccountDid()
        useEffect(() => {
          if (other) return
          precacheList(queryClient, view)
        }, [other, queryClient, view])
      }
    `),
      // The viewer may be checked after the read.
      sharedValid(`
      import {useProfileQuery} from '#/state/queries/profile'
      function useViewerProfile(did) {
        const asCurrent = useProfileQuery({did})
        const other = useOtherViewerAccountDid()
        return other ? undefined : asCurrent
      }
    `),
      sharedValid(`
      function Title() {
        const viewer = useViewerAccountDid()
        const {currentAccount} = useSession()
      }
    `),
      sharedValid(`
      import {useOtherViewerAccountDid as useOther} from '#/features/actAsOtherAccount/ViewerAccount'
      function Card({url}) {
        const other = useOther()
        useResolveLinkQuery(url)
      }
    `),
    ],
    invalid: [
      sharedInvalid(`
      import {precacheList} from '#/state/queries/feed'
      function Link({view}) {
        const queryClient = useQueryClient()
        useEffect(() => {
          precacheList(queryClient, view)
        }, [queryClient, view])
      }
    `),
      sharedInvalid(`
      import {useProfileQuery} from '#/state/queries/profile'
      function Card({did}) {
        return useProfileQuery({did})
      }
    `),
      sharedInvalid(`
      import {useProfileQuery as useProfile} from '#/state/queries/profile'
      function Card({did}) {
        return useProfile({did})
      }
    `),
      sharedInvalid(`
      function Title() {
        const {currentAccount} = useSession()
      }
    `),
      sharedInvalid(`
      function Card({url}) {
        useResolveLinkQuery(url)
      }
    `),
      // A check in another component does not cover this one.
      sharedInvalid(`
      import {useProfileQuery} from '#/state/queries/profile'
      function Outer() {
        const other = useOtherViewerAccountDid()
      }
      function Inner({did}) {
        return useProfileQuery({did})
      }
    `),
      // Members whose names cannot be checked are reported regardless.
      sharedInvalid(`import * as profile from '#/state/queries/profile'`),
    ],
  },
)
