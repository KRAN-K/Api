# API Key Vault

Store API keys encrypted, test whether they work, see the limits each provider reports, and sync them between devices with your Google account.

| Platform | File on the [Releases](https://github.com/KRAN-K/api/releases) page |
|---|---|
| Windows (installed) | `ApiKeyVault-Setup-x.y.z.exe` |
| Windows (single .exe, no install) | `ApiKeyVault-Portable-x.y.z.exe` |
| Android | `ApiKeyVault-x.y.z.apk` |
| Chrome | `ApiKeyVault-extension-x.y.z.zip`: unzip, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** |

The Windows files are not code-signed, so SmartScreen may warn: **More info → Run anyway**.

## Google sync setup (once)

After this, signing in is one button and Google's own pop-up.

1. Open <https://console.cloud.google.com> and create a project.
2. **APIs & Services → Library**: enable **Google Drive API**.
3. **Google Auth Platform**: choose **External**, fill in the app name and your email, add the scopes `.../auth/drive.appdata` and `.../auth/userinfo.email` under **Data access**, then under **Audience** add yourself as a **Test user** (or publish the app, which needs a homepage and privacy policy).
4. **Clients → Create client**, three times:

| Client type | What to enter | Where the result goes |
|---|---|---|
| Android | Package `com.krank.apikeyvault`, SHA-1 `A9:1A:C9:C4:2D:BE:E9:8D:EC:11:FC:A0:7A:27:DB:61:7F:11:42:AD` | nowhere, Google matches the app |
| Desktop app | a name | ID and secret into `app/js/config.js` |
| Chrome Extension | Item ID `iffpclemcbikoipdeecjnohkkhhkkmbm` | ID into `app/js/config.js` |

5. Edit `app/js/config.js`, then release a new version (below). Android works without a new release.

Use the same Google account and the same password or PIN on every device. The extension signs in with the account Chrome is signed in to.

**Without Google Play** (some Raspberry Pi Android builds): create a **TVs and Limited Input devices** client and use **Settings → Sign in with a code instead**.

## Connections

**Connections** reads keys from other services and lets you pick which to import.

* **GitHub**: a fine-grained token with read-only Contents, Secrets and Secret scanning alerts. Finds keys GitHub flagged as exposed and keys written in config files. Actions secrets show as names only; GitHub never returns their values.
* **Google Cloud**: enable **API Keys API** and **Cloud Resource Manager API** in the project that holds your OAuth clients, and add the `.../auth/cloud-platform.read-only` scope under **Data access**. Lists every API key with its restrictions.
* **Other services**: give a name, the address that lists your keys as JSON, and a token.

## Locking and logging out

* **Lock** closes the vault and keeps you signed in.
* **Log out** also turns off Google sign-in and fingerprint / face unlock on this device. Saved keys stay, encrypted.
* **Settings → Auto log out**: idle time, whether idle locks or logs out, and log out when the app is closed.

## Developer extras

* Themes: Crimson (default), Terminal, Dracula, Ocean and Light (**Settings → Theme**).
* The version number at the top checks for updates when tapped. The app also checks at start-up, hourly while open, and when you return to it.
* The Chrome extension updates itself: tap the version number, then **Update now**. The first time it asks for the folder Chrome loaded it from.
* The home page shows which Google account is logged in, through what, and how the vault was opened.
* Every card has its own **Test** button, even when closed.
* Delete is at the bottom of an open card and asks a second time. **Renew on provider’s site** opens the right page; expiry dates GitHub and OpenRouter report are filled in by **Test**.
* Key cards start folded to just the name; tap the arrow for details, account facts and limits.
* Upload a `.txt` or `.env` file (**Settings → Import and export**) and review the keys found before importing.
* **Log in with Google** is on the first screen; tick the box once to skip typing.
* The provider is picked automatically when you paste a key.
* Copy one key or all of them as `.env` lines. Copy the test request as `curl`.
* Status counters that filter the list, expiry warnings and an activity log.
* **Log in with Google** (off by default, **Settings → Google sync**). It saves your password or PIN in the app's hidden Drive folder, so your Google account alone can then open the vault.

## What can be checked

| Provider | Test | Limit details |
|---|---|---|
| OpenAI, Anthropic, Groq, Mistral | yes | rate limits with **Deep check** (one tiny request, may cost a fraction of a cent) |
| OpenRouter | yes | credit limit, remaining, usage |
| DeepSeek | yes | balance |
| ElevenLabs | yes | plan, characters used and limit |
| GitHub | yes | rate limit, scopes, expiry |
| Gemini | yes | per-model token limits (not account quota) |
| xAI | yes | permissions and block flags |
| Hugging Face, Replicate, Stripe, Cohere, Together | yes | basic account details only |
| Anything else | with your own test address | rate-limit headers, if sent |

Providers do not all expose limits through a key. Where they don't, use the notes and expiry fields.

## Security

* Keys are encrypted with AES-256-GCM, using a key derived from your master password (PBKDF2-SHA256, 600,000 rounds). Google Drive only receives the encrypted file, in the app's hidden folder.
* A test sends a key only to that provider (or to the address you enter for a custom one).
* The vault locks after 10 idle minutes. A forgotten password or PIN cannot be recovered.
* At setup you choose a password (8+ characters) or a PIN (6+ digits). A PIN is much weaker if someone copies the encrypted file.
* Android 10+: optional fingerprint or face unlock. Only biometrics that Android rates as strong are offered, so some phones' face unlock will not appear.

## Releasing an update

```
npm version patch        # or minor / major
git push --follow-tags
```

GitHub Actions builds everything and publishes the release. The apps notice it under **Settings → Updates**. The installed Windows app updates itself; the others open the download.

**Android signing:** add two repository secrets (Settings → Secrets and variables → Actions): `ANDROID_KEYSTORE_B64` (the keystore file, base64) and `ANDROID_KEYSTORE_PASSWORD`. Without them the release has no APK. Keep the keystore safe and never commit it: Android only installs updates signed with the same key.

## Development

`npm ci`, then `npm test`, `npm start` (desktop), `npm run build:ext`, `npm run build:win`, or `gradle -p android :app:assembleRelease`.
