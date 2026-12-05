const {RuleTester} = require('oxlint/plugins-dev')
const requireNamedAccount = require('../require-named-account')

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
    implicitImports: [{source: '#/state/session', names: ['useAppviewClient']}],
    hooksTakingAccount: ['useResolveLinkQuery'],
  },
]

describe('require-named-account', () => {
  ruleTester.run('require-named-account', requireNamedAccount, {
    valid: [
      {code: `import {useSession} from '#/state/session'`, options},
      {code: `useResolveLinkQuery(url, {accountDid})`, options},
      {code: `useResolveLinkQuery(url, {accountDid: undefined})`, options},
      {code: `useResolveLinkQuery(url, {...opts})`, options},
      {
        code: `import {useAppviewClient} from '#/state/session'`,
        filename: 'src/view/com/composer/Composer.test.tsx',
        options,
      },
    ],
    invalid: [
      {
        code: `import {useAppviewClient} from '#/state/session'`,
        options,
        errors: 1,
      },
      {code: `useResolveLinkQuery(url)`, options, errors: 1},
      {code: `useResolveLinkQuery(url, {})`, options, errors: 1},
    ],
  })
})
