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

1. Open <https://console.cloud.google.com> and create a project.
2. **APIs & Services → Library**: enable **Google Drive API**.
3. **Google Auth Platform** (consent screen): choose **External**, fill in the app name and your email.
4. Under **Data access**, add the scope `.../auth/drive.appdata`.
5. Under **Audience**, press **Publish app**. If it stays in *Testing*, Google signs you out every 7 days.
6. **Clients → Create client**, type **TVs and Limited Input devices**. Copy the client ID and secret.
7. On each device: **Settings → Google sync**, paste both, press **Sign in with Google**, and enter the code on Google's page.

Use the same client, Google account and master password on every device.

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
* The vault locks after 10 idle minutes. A forgotten master password cannot be recovered.

## Releasing an update

```
npm version patch        # or minor / major
git push --follow-tags
```

GitHub Actions builds everything and publishes the release. The apps notice it under **Settings → Updates**. The installed Windows app updates itself; the others open the download.

**Android signing:** add two repository secrets (Settings → Secrets and variables → Actions): `ANDROID_KEYSTORE_B64` (the keystore file, base64) and `ANDROID_KEYSTORE_PASSWORD`. Without them the release has no APK. Keep the keystore safe and never commit it: Android only installs updates signed with the same key.

## Development

`npm ci`, then `npm test`, `npm start` (desktop), `npm run build:ext`, `npm run build:win`, or `gradle -p android :app:assembleRelease`.
