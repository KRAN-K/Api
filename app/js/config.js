// Google sign-in IDs for one-tap login. Fill in once: see "Google sync setup" in README.md.
// The Android app needs nothing here (Google matches it by package name and signing key).
globalThis.GOOGLE = {
  desktopClientId: '',     // OAuth client of type "Desktop app"
  desktopClientSecret: '', // Google does not treat this as confidential for desktop apps
  extensionClientId: '584414303453-m74rcj4oh9qm7cvm20q5r8ble9jo04o2.apps.googleusercontent.com' // OAuth client of type "Chrome Extension"
};
