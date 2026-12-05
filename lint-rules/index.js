'use strict'

const plugin = {
  meta: {
    name: 'eslint-plugin-bsky-internal',
    version: '1.0.0',
  },
  rules: {
    'avoid-unwrapped-text': require('./avoid-unwrapped-text'),
    'use-prefixed-imports': require('./use-prefixed-imports'),
    'lingui-msg-rule': require('./lingui-msg-rule'),
    'require-named-account': require('./require-named-account'),
  },
}

module.exports = plugin
