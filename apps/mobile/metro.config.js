const { getSentryExpoConfig } = require('@sentry/react-native/metro');
const path = require('node:path');

const config = getSentryExpoConfig(__dirname, {
  annotateReactComponents: false,
  includeWebReplay: false
});

config.watchFolders = [...(config.watchFolders ?? []), path.resolve(__dirname, '../../packages/image-input')];
module.exports = config;
