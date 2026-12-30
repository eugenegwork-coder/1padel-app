import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const base = JSON.parse(readFileSync(new URL('../app.json', import.meta.url))).expo;
const profiles = JSON.parse(readFileSync(new URL('../eas.json', import.meta.url))).build;

test('all EAS test profiles enable device preview without hardcoded API or submit', () => {
  for (const name of ['preview', 'simulator', 'testflight', 'play-internal']) {
    const profile = profiles[name];
    const env = { ...profiles[profile.extends]?.env, ...profile.env };
    assert.equal(env.EXPO_PUBLIC_DEVICE_PREVIEW, '1');
    assert.equal(env.EXPO_PUBLIC_API_BASE_URL, undefined);
  }
  assert.equal(profiles.preview.distribution, 'internal');
  assert.equal(profiles.simulator.ios.simulator, true);
  assert.equal(profiles.testflight.distribution, 'store');
  assert.equal(profiles.preview.android.buildType, 'apk');
  assert.equal(profiles['play-internal'].distribution, 'store');
  assert.equal(profiles['play-internal'].android.buildType, 'app-bundle');
  assert.equal(JSON.parse(readFileSync(new URL('../eas.json', import.meta.url))).submit, undefined);
});

test('test build config fails closed without service origin and is a separate iOS and Android targets', () => {
  const run = (env) => execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("./app.config.cjs")({config:JSON.parse(require("fs").readFileSync("app.json")).expo})))'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, EXPO_PUBLIC_API_BASE_URL: '', EXPO_PUBLIC_DEVICE_PREVIEW: '', EAS_BUILD_PROFILE: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8',
  });
  for (const profile of Object.keys(profiles)) assert.throws(() => run({ EAS_BUILD_PROFILE: profile }));
  assert.throws(() => run({ EXPO_PUBLIC_DEVICE_PREVIEW: '1' }));
  assert.throws(() => run({ EXPO_PUBLIC_DEVICE_PREVIEW: '1', EXPO_PUBLIC_API_BASE_URL: 'https://1-padel.com' }));
  const ordinary = JSON.parse(run({}));
  assert.equal(ordinary.name, base.name);
  assert.equal(ordinary.scheme, base.scheme);
  const preview = JSON.parse(run({ EXPO_PUBLIC_DEVICE_PREVIEW: '1', EXPO_PUBLIC_API_BASE_URL: 'https://preview.invalid' }));
  assert.equal(preview.name, '1-Padel TEST');
  assert.notEqual(preview.scheme, ordinary.scheme);
  assert.equal(preview.ios.bundleIdentifier, 'com.onepadel.app.preview');
  assert.equal(preview.android.package, 'com.onepadel.app.preview');
  assert.notEqual(ordinary.android?.package, preview.android.package);
  assert.equal(preview.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.equal(preview.updates.enabled, false);
  assert.equal(preview.extra.eas.projectId, base.extra.eas.projectId);
});
