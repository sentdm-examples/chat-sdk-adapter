import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ValidationError } from '@chat-adapter/shared';
import { createSentAdapter } from '../src/index.ts';
import { resolveConfig } from '../src/config.ts';
import { PROFILE, ORG, quietLogger } from './helpers.ts';

const key = 'a-key-for-the-test';

describe('the settings', () => {
  test('the API key is required, from the options or from SENT_DM_API_KEY', () => {
    assert.throws(() => resolveConfig({}, {}), (error: unknown) => error instanceof ValidationError && /SENT_DM_API_KEY/.test(error.message));
    assert.equal(resolveConfig({ apiKey: key }, {}).apiKey, key);
    assert.equal(resolveConfig({}, { SENT_DM_API_KEY: key }).apiKey, key);
    assert.equal(resolveConfig({ apiKey: 'from-options' }, { SENT_DM_API_KEY: key }).apiKey, 'from-options');
  });

  test('a replacement API object needs no key', () => {
    const api = { me: async () => ({ id: ORG, name: null }), send: async () => ({ messageId: 'x', channel: null, body: null, simulated: false }), listMessages: async () => ({ messages: [], hasMore: false, skipped: 0 }), getMessage: async () => null };
    assert.doesNotThrow(() => createSentAdapter({ api, logger: quietLogger() }));
  });

  test('the webhook secret is a text, a list or a comma separated environment value, with blanks dropped', () => {
    assert.deepEqual(resolveConfig({ apiKey: key, webhookSecret: 'one' }, {}).webhookSecrets, ['one']);
    assert.deepEqual(resolveConfig({ apiKey: key, webhookSecret: ['one', ' two '] }, {}).webhookSecrets, ['one', 'two']);
    assert.deepEqual(resolveConfig({ apiKey: key }, { SENT_DM_WEBHOOK_SECRET: 'one, two,,' }).webhookSecrets, ['one', 'two']);
    assert.deepEqual(resolveConfig({ apiKey: key }, {}).webhookSecrets, []);
  });

  test('profile and account ids are compared in lower case', () => {
    const config = resolveConfig({ apiKey: key, profileId: PROFILE.toUpperCase(), accountId: ORG.toUpperCase() }, {});
    assert.equal(config.profileId, PROFILE);
    assert.equal(config.accountId, ORG);
    assert.equal(resolveConfig({ apiKey: key }, { SENT_PROFILE_ID: PROFILE }).profileId, PROFILE);
  });

  test('the environment sets the base address, the sandbox and the account', () => {
    const config = resolveConfig({ apiKey: key }, { SENT_BASE_URL: 'http://127.0.0.1:4010', SENT_SANDBOX: 'true', SENT_ACCOUNT_ID: ORG });
    assert.equal(config.baseUrl, 'http://127.0.0.1:4010');
    assert.equal(config.sandbox, true);
    assert.equal(config.accountId, ORG);
    assert.equal(resolveConfig({ apiKey: key }, { SENT_SANDBOX: 'no' }).sandbox, false);
    assert.equal(resolveConfig({ apiKey: key }, {}).baseUrl, undefined);
  });

  test('the profiles to hear are false, true, or a list in lower case', () => {
    assert.equal(resolveConfig({ apiKey: key }, {}).acceptProfiles, false);
    assert.equal(resolveConfig({ apiKey: key, acceptProfileEvents: true }, {}).acceptProfiles, true);
    const list = resolveConfig({ apiKey: key, acceptProfileEvents: [PROFILE.toUpperCase()] }, {}).acceptProfiles;
    assert.ok(list instanceof Set && list.has(PROFILE));
  });

  test('sizes must be whole numbers of at least 2, and a history page is at most 100', () => {
    for (const bad of [{ smsMaxLength: 1 }, { whatsappMaxLength: 2.5 }, { historyPageSize: 0 }, { historyMaxPages: -1 }, { historyPageSize: 101 }]) {
      assert.throws(() => resolveConfig({ apiKey: key, ...bad }, {}), ValidationError, JSON.stringify(bad));
    }
    assert.doesNotThrow(() => resolveConfig({ apiKey: key, historyPageSize: 100, smsMaxLength: 2 }, {}));
  });

  test('the bot is named sent-bot unless told otherwise', () => {
    assert.equal(createSentAdapter({ apiKey: key, logger: quietLogger() }).userName, 'sent-bot');
    assert.equal(createSentAdapter({ apiKey: key, userName: 'juniper', logger: quietLogger() }).userName, 'juniper');
    assert.equal(createSentAdapter({ apiKey: key, logger: quietLogger() }).name, 'sent');
  });
});
