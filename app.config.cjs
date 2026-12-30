const { previewOrigin } = require('./config/backend.cjs');

module.exports = ({ config }) => {
  const preview = process.env.EXPO_PUBLIC_DEVICE_PREVIEW === '1';
  if (['preview', 'simulator', 'testflight', 'play-internal'].includes(process.env.EAS_BUILD_PROFILE) && !preview) {
    throw new Error('Device test profiles must enable EXPO_PUBLIC_DEVICE_PREVIEW');
  }
  if (preview) previewOrigin(process.env.EXPO_PUBLIC_API_BASE_URL);
  return {
    ...config,
    ...(preview ? {
      name: '1-Padel TEST',
      scheme: 'onepadel-test',
      ios: { ...config.ios, bundleIdentifier: 'com.onepadel.app.preview', infoPlist: { ...config.ios?.infoPlist, NSAppTransportSecurity: { NSAllowsArbitraryLoads: false } } },
      android: { ...config.android, package: 'com.onepadel.app.preview' },
      updates: { ...config.updates, enabled: false },
    } : {}),
    plugins: [...(config.plugins || []), 'expo-secure-store'],
    web: { ...config.web, output: 'single' },
    experiments: { ...config.experiments, baseUrl: process.env.PADEL_WEB_BASE_PATH || '' },
  };
};
