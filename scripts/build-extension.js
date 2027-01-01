const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { version } = require('../package.json');
require('../app/js/config.js');
const clientId = globalThis.GOOGLE.extensionClientId;
// A fixed public key keeps the extension ID the same everywhere, which Google sign-in requires.
const key = fs.readFileSync(path.join(root, 'extension', 'key.pub'), 'utf8').trim();
const out = path.join(root, 'dist', 'extension');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'app'), out, { recursive: true });
fs.copyFileSync(path.join(root, 'extension', 'background.js'), path.join(out, 'background.js'));
const hosts = ['api.openai.com', 'api.xkiro.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'openrouter.ai', 'api.groq.com', 'api.mistral.ai', 'api.deepseek.com', 'api.x.ai', 'api.together.xyz', 'api.cohere.com', 'huggingface.co', 'api.replicate.com', 'api.elevenlabs.io', 'api.github.com', 'api.stripe.com', 'api.venice.ai', 'api.numes.ai', 'api.nicrron.ai', 'api.aimlapi.com', 'xfield.cloud.brutal.ai', 'aihorde.net', 'oai.aihorde.net', 'api.orcarouter.ai', 'api.laxgate.com', 'oauth2.googleapis.com', 'www.googleapis.com', 'cloudresourcemanager.googleapis.com', 'apikeys.googleapis.com', 'github.com', '*.githubusercontent.com'];
const icons = Object.fromEntries([16, 32, 48, 128].map((n) => [n, `icons/icon${n}.png`]));
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'API Key Vault', version,
  description: 'Store API keys encrypted, test them, see limits and sync with Google.',
  icons: icons,
  action: { default_title: 'API Key Vault', default_icon: icons },
  background: { service_worker: 'background.js' },
  key,
  permissions: ['storage', 'identity'],
  ...(clientId ? { oauth2: { client_id: clientId, scopes: ['https://www.googleapis.com/auth/drive.appdata', 'https://www.googleapis.com/auth/userinfo.email'] } } : {}),
  host_permissions: hosts.map((h) => `https://${h}/*`),
  optional_host_permissions: ['https://*/*'],
  minimum_chrome_version: '116'
}, null, 2));
console.log('Extension built in dist/extension');
