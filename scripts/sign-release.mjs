// Prepares `release-assets/` for publishing: checks that every expected file is
// there, signs the updater manifest and writes SHA-256 sums for all of them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const tag = String(process.env.ATRIA_RELEASE_TAG || process.env.GITHUB_REF_NAME || '').trim();
const privatePem = process.env.ATRIA_UPDATE_PRIVATE_KEY;
const repository = 'Manixpcshot/atria-ai';
const dir = path.resolve('release-assets');
if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('ATRIA_RELEASE_TAG must be a stable vMAJOR.MINOR.PATCH tag');
if (!privatePem) throw new Error('ATRIA_UPDATE_PRIVATE_KEY is not configured in GitHub Actions secrets');

// The binaries carry the version from these two files; a tag that disagrees
// would ship an update that keeps offering itself.
const version = tag.slice(1);
const appVersion = JSON.parse(fs.readFileSync('crates/atria-app/tauri.conf.json', 'utf8')).version;
const cargoVersion = /\[workspace\.package\][^[]*?\nversion\s*=\s*"([^"]+)"/.exec(fs.readFileSync('Cargo.toml', 'utf8'))?.[1];
if (appVersion !== version || cargoVersion !== version) {
  throw new Error(`tag ${tag} does not match the sources (tauri.conf.json ${appVersion}, Cargo.toml ${cargoVersion})`);
}

const updaterFiles = ['atria.exe', 'Atria-Dawn-win64.zip'];
const files = [
  ...updaterFiles,
  'atria-cli.exe',
  'Atria-Dawn-macos.dmg',
  'atria-cli',
  `Atria_${version}_amd64.deb`,
  `Atria_${version}_amd64.AppImage`,
  'atria-cli-linux-x86_64',
];
const missing = files.filter((name) => !fs.existsSync(path.join(dir, name)));
if (missing.length) throw new Error(`release files are missing: ${missing.join(', ')}`);

const described = files.map((name) => {
  const bytes = fs.readFileSync(path.join(dir, name));
  return {
    name,
    url: `https://github.com/${repository}/releases/download/${tag}/${name}`,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
    size: bytes.byteLength,
  };
});

// Only the Windows app updates itself through the signed manifest; the CLI
// reads SHA256SUMS.txt, so that file lists every download.
const manifest = {
  version,
  tag,
  release_url: `https://github.com/${repository}/releases/tag/${tag}`,
  assets: described.filter((asset) => updaterFiles.includes(asset.name)),
};
const bytes = Buffer.from(JSON.stringify(manifest), 'utf8');
const signature = crypto.sign(null, bytes, crypto.createPrivateKey(privatePem)).toString('hex');
fs.writeFileSync(path.join(dir, 'update-manifest.json'), bytes);
fs.writeFileSync(path.join(dir, 'update-manifest.sig'), `${signature}\n`, { mode: 0o644 });
fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), described.map((asset) => `${asset.sha256}  ${asset.name}`).join('\n') + '\n');
console.log(`Signed ${tag} update manifest; checksums for: ${files.join(', ')}`);
