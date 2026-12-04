// Extra inputs of the native fingerprint (the runtime version of self-hosted
// app updates, docs/self-hosting.md section 5). @expo/fingerprint counts a
// package by name and version only and looks for patches in apps/native only;
// our pnpm patches (repo root patches/, several touch native code) would
// otherwise not change it, and a JS update could reach a binary built without
// the patch.
/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  extraSources: [
    { type: 'dir', filePath: '../../patches', reasons: ['pnpmPatches'] },
  ],
}
