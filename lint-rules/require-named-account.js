const path = require('node:path')

/**
 * In code that can act as an account other than the current one, every
 * request must name the account it acts as. Reports:
 *
 * - imports of hooks that implicitly act as the current account (the
 *   `implicitImports` option, e.g. `useAppviewClient` from '#/state/session'),
 *   whichever module they are imported or re-exported from, and calls to them
 *   through a namespace;
 * - namespace imports, `export *` and dynamic imports of the modules in
 *   `implicitImports`, whose members cannot be checked by name;
 * - calls to hooks that act as the current account unless given an
 *   `accountDid` (the `hooksTakingAccount` option), unless an options object
 *   passes one. `accountDid: undefined` does not count, and neither does an
 *   `accountDid` followed by a spread, which could replace it: a spread's
 *   contents cannot be checked, so the `accountDid` must come after it;
 * - reads of `currentAccount` from `useSession()`, which is the current
 *   account, not necessarily the one the code acts as. Where the current
 *   account is meant (e.g. the default posting account, or the current
 *   account's drafts list), disable the rule for that line and say why.
 *
 * - calls to functions that write into the current account's caches (the
 *   `currentAccountCacheWrites` option, e.g. `precacheList`), which must not
 *   be given what was read as another account.
 *
 * A hook added later that can act as another account through an `accountDid`
 * option belongs in `hooksTakingAccount`; one that always acts as the current
 * account belongs in `implicitImports`.
 *
 * Shared components that the composer also renders as the account posting
 * (feed and list cards, embeds, chat invites) are used everywhere else as the
 * current account, so their reads and writes cannot be banned outright. For
 * those files, the `viewerHooks` option names the hooks that tell code which
 * account it is shown as (e.g. `useOtherViewerAccountDid`). Then each read or
 * write above is reported at the call rather than the import, and only if no
 * function enclosing it calls one of those hooks: a component that asks which
 * account it is shown as is trusted to act as that account. Callers of the
 * component elsewhere need no change.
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
          currentAccountCacheWrites: {type: 'array', items: {type: 'string'}},
          viewerHooks: {type: 'array', items: {type: 'string'}},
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
    const {
      implicitImports = [],
      hooksTakingAccount = [],
      currentAccountCacheWrites = [],
      viewerHooks = [],
    } = context.options[0] || {}
    const bannedSources = new Set(implicitImports.map(entry => entry.source))
    const bannedNames = new Set(implicitImports.flatMap(entry => entry.names))
    const hooks = new Set(hooksTakingAccount)
    const cacheWrites = new Set(currentAccountCacheWrites)
    const viewerHookNames = new Set(viewerHooks)
    /** Local names of `viewerHooks`, including any imported under another. */
    const viewerHookLocals = new Set(viewerHooks)
    /** Whether reads and writes are allowed where the viewer is checked. */
    const isShared = viewerHookNames.size > 0
    /** Local names of `hooksTakingAccount` hooks imported under another name. */
    const hookAliases = new Set()
    /** Local names of `implicitImports` hooks, to the names they export. */
    const implicitLocals = new Map()
    /** Local names of `currentAccountCacheWrites`, to the names they export. */
    const cacheWriteLocals = new Map()
    /** Functions that call one of `viewerHooks` directly. */
    const viewerCheckedFunctions = new Set()
    /** Reports that a viewer check in an enclosing function would excuse. */
    const deferred = []
    /** Local names of `useSession` from '#/state/session'. */
    const useSessionNames = new Set(['useSession'])
    /** Variables holding the result of `useSession()`. */
    const sessionVariables = new Set()

    /**
     * The module a source names, in the `#/` form the options use, so that
     * `#/state/session/index` or a relative path to it count as
     * '#/state/session'.
     */
    function normalizeSource(source) {
      let normalized = source
      if (source.startsWith('.') && context.filename) {
        const resolved = path.resolve(path.dirname(context.filename), source)
        const srcIndex = resolved.split(path.sep).lastIndexOf('src')
        if (srcIndex === -1) {
          return source
        }
        normalized =
          '#/' +
          resolved
            .split(path.sep)
            .slice(srcIndex + 1)
            .join('/')
      }
      return normalized
        .replace(/\.[jt]sx?$/, '')
        .replace(/\.(web|native|ios|android)$/, '')
        .replace(/\/index$/, '')
    }

    function isBannedSource(source) {
      return (
        typeof source === 'string' && bannedSources.has(normalizeSource(source))
      )
    }

    function nameOf(node) {
      if (!node) return undefined
      if (node.type === 'Identifier') return node.name
      if (node.type === 'Literal' && typeof node.value === 'string') {
        return node.value
      }
      return undefined
    }

    function propertyName(member) {
      if (member.computed) {
        return member.property.type === 'Literal'
          ? nameOf(member.property)
          : undefined
      }
      return nameOf(member.property)
    }

    function isUndefined(node) {
      return (
        (node.type === 'Identifier' && node.name === 'undefined') ||
        (node.type === 'UnaryExpression' && node.operator === 'void')
      )
    }

    /**
     * Whether an options object names the account: it has an `accountDid`
     * that is not `undefined`, with no spread after it.
     */
    function passesAccountDid(args) {
      return args.some(arg => {
        if (arg.type !== 'ObjectExpression') {
          return false
        }
        let named = false
        for (const prop of arg.properties) {
          if (prop.type === 'SpreadElement') {
            named = false
          } else if (
            prop.type === 'Property' &&
            !prop.computed &&
            nameOf(prop.key) === 'accountDid'
          ) {
            named = !isUndefined(prop.value)
          }
        }
        return named
      })
    }

    function isUseSessionCall(node) {
      if (!node || node.type !== 'CallExpression') return false
      const {callee} = node
      return (
        (callee.type === 'Identifier' && useSessionNames.has(callee.name)) ||
        (callee.type === 'MemberExpression' &&
          propertyName(callee) === 'useSession')
      )
    }

    function isSession(node) {
      return (
        isUseSessionCall(node) ||
        (node.type === 'Identifier' && sessionVariables.has(node.name))
      )
    }

    const FUNCTION_TYPES = new Set([
      'FunctionDeclaration',
      'FunctionExpression',
      'ArrowFunctionExpression',
    ])

    function enclosingFunction(node) {
      for (let n = node.parent; n; n = n.parent) {
        if (FUNCTION_TYPES.has(n.type)) {
          return n
        }
      }
      return undefined
    }

    /**
     * Reports a read or write as the current account. In shared files this
     * waits for the end of the file, since the viewer may be checked after it.
     */
    function reportAsCurrent(node, message) {
      if (isShared) {
        deferred.push({node, message})
      } else {
        context.report({node, message})
      }
    }

    const sharedHint = () =>
      ` It can be shown as another account: call ${[...viewerHookNames]
        .map(name => `${name}()`)
        .join(
          ' or ',
        )} in the same component or hook and act as that account when it is set.`

    function hint() {
      return isShared ? sharedHint() : ''
    }

    function reportCurrentAccount(node) {
      reportAsCurrent(
        node,
        'useSession().currentAccount is the current account, which code here may not be acting as. Use the account it acts as; where the current account is meant, disable this rule for the line and say why.' +
          hint(),
      )
    }

    function implicitMessage(name) {
      return (
        `${name}() acts as the current account. Code here can act as another account: get clients for a named account with useGetAccountClients(), or use a hook that takes an accountDid.` +
        hint()
      )
    }

    function reportImplicit(node, name) {
      context.report({node, message: implicitMessage(name)})
    }

    function cacheWriteMessage(name) {
      return (
        `${name}() writes into the current account's caches. Code here can show what another account read, which must not be written there.` +
        hint()
      )
    }

    function reportUncheckable(node, source) {
      context.report({
        node,
        message: `Import the names you need from '${source}' by name, so that those acting as the current account can be caught.`,
      })
    }

    return {
      ImportDeclaration(node) {
        const source = node.source.value
        for (const specifier of node.specifiers) {
          if (specifier.type === 'ImportNamespaceSpecifier') {
            if (isBannedSource(source)) {
              reportUncheckable(specifier, source)
            }
            continue
          }
          if (specifier.type !== 'ImportSpecifier') {
            continue
          }
          const imported = nameOf(specifier.imported)
          if (bannedNames.has(imported)) {
            if (isShared) {
              implicitLocals.set(specifier.local.name, imported)
            } else {
              reportImplicit(specifier, imported)
            }
          }
          if (cacheWrites.has(imported)) {
            cacheWriteLocals.set(specifier.local.name, imported)
          }
          if (viewerHookNames.has(imported)) {
            viewerHookLocals.add(specifier.local.name)
          }
          if (hooks.has(imported) && specifier.local.name !== imported) {
            hookAliases.add(specifier.local.name)
          }
          if (
            imported === 'useSession' &&
            normalizeSource(source) === '#/state/session'
          ) {
            useSessionNames.add(specifier.local.name)
          }
        }
      },
      ExportNamedDeclaration(node) {
        if (!node.source) {
          return
        }
        for (const specifier of node.specifiers) {
          const local = nameOf(specifier.local)
          if (bannedNames.has(local)) {
            reportImplicit(specifier, local)
          }
        }
      },
      ExportAllDeclaration(node) {
        if (isBannedSource(node.source.value)) {
          reportUncheckable(node, node.source.value)
        }
      },
      ImportExpression(node) {
        if (
          node.source.type === 'Literal' &&
          isBannedSource(node.source.value)
        ) {
          reportUncheckable(node, node.source.value)
        }
      },
      VariableDeclarator(node) {
        if (!node.init || !isSession(node.init)) {
          return
        }
        if (node.id.type === 'Identifier') {
          sessionVariables.add(node.id.name)
        } else if (node.id.type === 'ObjectPattern') {
          for (const prop of node.id.properties) {
            if (prop.type === 'RestElement') {
              reportCurrentAccount(prop)
            } else if (
              prop.computed
                ? prop.key.type === 'Literal' &&
                  nameOf(prop.key) === 'currentAccount'
                : nameOf(prop.key) === 'currentAccount'
            ) {
              reportCurrentAccount(prop)
            }
          }
        }
      },
      MemberExpression(node) {
        if (propertyName(node) === 'currentAccount' && isSession(node.object)) {
          reportCurrentAccount(node)
        }
      },
      CallExpression(node) {
        const {callee} = node
        let name
        if (callee.type === 'Identifier') {
          name = callee.name
          if (viewerHookLocals.has(name)) {
            const fn = enclosingFunction(node)
            if (fn) viewerCheckedFunctions.add(fn)
            return
          }
          if (implicitLocals.has(name)) {
            reportAsCurrent(node, implicitMessage(implicitLocals.get(name)))
            return
          }
          if (cacheWriteLocals.has(name)) {
            reportAsCurrent(node, cacheWriteMessage(cacheWriteLocals.get(name)))
            return
          }
        } else if (callee.type === 'MemberExpression') {
          name = propertyName(callee)
          if (bannedNames.has(name)) {
            reportAsCurrent(node, implicitMessage(name))
            return
          }
          if (cacheWrites.has(name)) {
            reportAsCurrent(node, cacheWriteMessage(name))
            return
          }
        }
        if (name === 'require' && node.arguments[0]?.type === 'Literal') {
          if (isBannedSource(node.arguments[0].value)) {
            reportUncheckable(node, node.arguments[0].value)
          }
          return
        }
        if (
          (hooks.has(name) || hookAliases.has(name)) &&
          !passesAccountDid(node.arguments)
        ) {
          reportAsCurrent(
            node,
            `${name}() acts as the current account unless given an accountDid. Code here can act as another account: pass the account it acts as, after any spread.` +
              hint(),
          )
        }
      },
      'Program:exit'() {
        for (const {node, message} of deferred) {
          let checked = false
          for (let n = node.parent; n && !checked; n = n.parent) {
            checked = viewerCheckedFunctions.has(n)
          }
          if (!checked) {
            context.report({node, message})
          }
        }
      },
    }
  },
}
