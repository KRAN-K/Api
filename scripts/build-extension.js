const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const { version } = require('../package.json');
const out = path.join(root, 'dist', 'extension');
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, 'app'), out, { recursive: true });
fs.copyFileSync(path.join(root, 'extension', 'background.js'), path.join(out, 'background.js'));
const hosts = ['api.openai.com', 'api.anthropic.com', 'generativelanguage.googleapis.com', 'openrouter.ai', 'api.groq.com', 'api.mistral.ai', 'api.deepseek.com', 'api.x.ai', 'api.together.xyz', 'api.cohere.com', 'huggingface.co', 'api.replicate.com', 'api.elevenlabs.io', 'api.github.com', 'api.stripe.com', 'oauth2.googleapis.com', 'www.googleapis.com'];
fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'API Key Vault', version,
  description: 'Store API keys encrypted, test them, see limits and sync with Google.',
  action: { default_title: 'API Key Vault' },
  background: { service_worker: 'background.js' },
  permissions: ['storage'],
  host_permissions: hosts.map((h) => `https://${h}/*`),
  optional_host_permissions: ['https://*/*'],
  minimum_chrome_version: '116'
}, null, 2));
console.log('Extension built in dist/extension');
