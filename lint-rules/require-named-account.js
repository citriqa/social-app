/**
 * In code that can act as an account other than the current one, every
 * request must name the account it acts as. Reports:
 *
 * - imports of hooks that implicitly act as the current account (the
 *   `implicitImports` option, e.g. `useAppviewClient` from '#/state/session');
 * - calls to hooks that act as the current account unless given an
 *   `accountDid` (the `hooksTakingAccount` option), when no `accountDid` is
 *   passed in an options object.
 *
 * A hook added later that can act as another account through an `accountDid`
 * option belongs in `hooksTakingAccount`.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Require code that can act as another account to name the account',
    },
    schema: [
      {
        type: 'object',
        properties: {
          implicitImports: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: {type: 'string'},
                names: {type: 'array', items: {type: 'string'}},
              },
            },
          },
          hooksTakingAccount: {type: 'array', items: {type: 'string'}},
        },
      },
    ],
  },
  create(context) {
    // Tests import these hooks to mock them.
    if (
      /(\.test\.[jt]sx?|-test\.[jt]sx?)$|\/__tests__\//.test(context.filename)
    ) {
      return {}
    }
    const {implicitImports = [], hooksTakingAccount = []} =
      context.options[0] || {}
    const hooks = new Set(hooksTakingAccount)

    function passesAccountDid(args) {
      return args.some(
        arg =>
          arg.type === 'ObjectExpression' &&
          arg.properties.some(
            prop =>
              prop.type === 'SpreadElement' ||
              (prop.type === 'Property' &&
                ((prop.key.type === 'Identifier' &&
                  prop.key.name === 'accountDid') ||
                  (prop.key.type === 'Literal' &&
                    prop.key.value === 'accountDid'))),
          ),
      )
    }

    return {
      ImportDeclaration(node) {
        const banned = implicitImports.find(
          entry => entry.source === node.source.value,
        )
        if (!banned) {
          return
        }
        for (const specifier of node.specifiers) {
          if (
            specifier.type === 'ImportSpecifier' &&
            banned.names.includes(specifier.imported.name)
          ) {
            context.report({
              node: specifier,
              message: `${specifier.imported.name}() acts as the current account. Code here can act as another account: get clients for a named account with useGetAccountClients(), or pass it an accountDid.`,
            })
          }
        }
      },
      CallExpression(node) {
        if (
          node.callee.type === 'Identifier' &&
          hooks.has(node.callee.name) &&
          !passesAccountDid(node.arguments)
        ) {
          context.report({
            node,
            message: `${node.callee.name}() acts as the current account unless given an accountDid. Code here can act as another account: pass the account it acts as.`,
          })
        }
      },
    }
  },
}
