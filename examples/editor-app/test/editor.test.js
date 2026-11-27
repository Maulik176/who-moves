'use strict';
// The app's own tests: they mock the flags, so they stay green across the SDK upgrade.
const test = require('node:test');
const assert = require('node:assert/strict');
const { pickEditor } = require('../src/editor');

const flags = (on) => ({ isFeatureEnabled: (name) => name === 'editor_beta' && on });

test('beta customers get the new editor', () => {
  assert.equal(pickEditor(flags(true)), 'new-editor');
});

test('everyone else keeps the classic editor', () => {
  assert.equal(pickEditor(flags(false)), 'classic-editor');
});
