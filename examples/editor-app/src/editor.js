'use strict';
// A tiny app that picks which editor a customer sees from the `editor_beta` flag.
// Its own unit tests mock the flags, so they pass on any SDK version: exactly the gap
// Who Moves? covers (the SDK's targeting decision itself).

function pickEditor(flags) {
  return flags.isFeatureEnabled('editor_beta') ? 'new-editor' : 'classic-editor';
}

async function editorFor(flagsmith, customer) {
  const { id, ...traits } = customer;
  const flags = await flagsmith.getIdentityFlags(id, traits);
  return pickEditor(flags);
}

module.exports = { pickEditor, editorFor };
