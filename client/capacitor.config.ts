/**
 * Capacitor configuration for Obsidian Music iOS build.
 *
 * - appId and appName must match the electron-builder config
 *   (appId "com.obsidian.music", productName "Obsidian Music").
 * - webDir points to the Vite React build output (dist).
 * - CapacitorHttp is enabled so that native fetch (iOS) is CORS‑free,
 *   allowing /api/* routes to reach the local Electron server or
 *   on‑device resolvers without a Cloudflare tunnel.
 * - UIBackgroundModes (audio) will be injected into Info.plist by the
 *   GitHub Actions workflow (build-ios-ipa.yml).
 */
import 'capacitor/patient-capacitor';

export default {
  appId: 'com.obsidian.music',
  appName: 'Obsidian Music',
  webDir: 'dist',
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};
