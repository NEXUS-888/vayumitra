// Node-RED settings for VayuMitra (kept short on purpose).
// Full reference: https://nodered.org/docs/user-guide/runtime/configuration
const path = require('path');

module.exports = {
  uiPort: process.env.PORT || 1880,

  // Flows live in flows.json in this folder (it is in git, so judges see the exact pipeline).
  flowFile: 'flows.json',
  flowFilePretty: true,
  credentialSecret: false, // flows hold no secrets; the Gemini key comes from an env var

  // All real logic is in plain JS files in ./lib (unit-tested with `node --test`).
  // Function nodes call it as one-liners:  global.get('vm').correlate.onFeatures(...)
  functionGlobalContext: {
    vm: require('./lib'),
  },
  functionExternalModules: false,

  // The Copilot web UI: http://localhost:1880/copilot/
  httpStatic: [
    { path: path.join(__dirname, 'public'), root: '/copilot/' },
    { path: path.join(__dirname, 'shared', 'snapshots'), root: '/snapshots/' },   // blurred photos only
  ],

  // Local demo: the editor has no login, so docker-compose binds port 1880 to 127.0.0.1 only.
  // For a real deployment, set adminAuth here.

  diagnostics: { enabled: false },
  runtimeState: { enabled: false },
  telemetry: { enabled: false },
  editorTheme: {
    projects: { enabled: false },
    tours: false,
    palette: { catalogues: [] },
  },
  logging: {
    console: { level: 'info', metrics: false, audit: false },
  },
};
