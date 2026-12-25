import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('../app.json', import.meta.url))).expo;
const profiles = JSON.parse(readFileSync(new URL('../eas.json', import.meta.url))).build;

test('all EAS test profiles enable device preview without hardcoded API or submit', () => {
  for (const name of ['preview', 'simulator', 'testflight']) {
    const profile = profiles[name];
    const env = { ...profiles[profile.extends]?.env, ...profile.env };
    assert.equal(env.EXPO_PUBLIC_DEVICE_PREVIEW, '1');
    assert.equal(env.EXPO_PUBLIC_API_BASE_URL, undefined);
  }
  assert.equal(profiles.preview.distribution, 'internal');
  assert.equal(profiles.simulator.ios.simulator, true);
  assert.equal(profiles.testflight.distribution, 'store');
});

test('test build config fails closed without service origin and is a separate iOS target', () => {
  const run = (env) => execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("./app.config.cjs")({config:JSON.parse(require("fs").readFileSync("app.json")).expo})))'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, EXPO_PUBLIC_API_BASE_URL: '', EXPO_PUBLIC_DEVICE_PREVIEW: '', EAS_BUILD_PROFILE: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
  });
  assert.throws(() => run({ EAS_BUILD_PROFILE: 'preview' }));
  assert.throws(() => run({ EXPO_PUBLIC_DEVICE_PREVIEW: '1' }));
  assert.throws(() => run({ EXPO_PUBLIC_DEVICE_PREVIEW: '1', EXPO_PUBLIC_API_BASE_URL: 'https://1-padel.com' }));
  const ordinary = JSON.parse(run({}));
  assert.equal(ordinary.name, base.name);
  assert.equal(ordinary.scheme, base.scheme);
  const preview = JSON.parse(run({ EXPO_PUBLIC_DEVICE_PREVIEW: '1', EXPO_PUBLIC_API_BASE_URL: 'https://preview.invalid' }));
  assert.equal(preview.name, '1-Padel TEST');
  assert.notEqual(preview.scheme, ordinary.scheme);
  assert.equal(preview.ios.bundleIdentifier, 'com.onepadel.app.preview');
  assert.equal(preview.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.equal(preview.updates.enabled, false);
  assert.equal(preview.extra.eas.projectId, base.extra.eas.projectId);
});
