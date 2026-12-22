// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';

const buildScript = `
  import { build } from 'vite';
  await build({
    logLevel: 'silent',
    build: { outDir: process.argv[1], emptyOutDir: true },
    plugins: [{
      name: 'configuration-edit-probe', enforce: 'pre',
      transform(code, id) {
        if (id.endsWith('/LetsMeshSettings.vue')) {
          if (process.argv[2] === 'broken') throw new Error('intentional build failure');
          if (process.argv[2] === 'probe') {
            const label = "t('settings.LetsMeshSettings.saveSettings')";
            if (!code.includes(label)) throw new Error('Configuration edit probe did not match');
            return code.replace(label, label + " + ' (probe)'");
          }
          if (process.argv[2] === 'dependency') {
            return code.replace('<script setup lang="ts">', '<script setup lang="ts">\\nimport BuildProbe from "@/views/Help.vue";\\nconsole.log(BuildProbe);');
          }
        }
      },
    }],
  });
`;

function snapshot(root: string, prefix = '', files = new Map<string, string>()) {
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const relative = join(prefix, entry.name);
    if (entry.isDirectory()) snapshot(root, relative, files);
    else files.set(relative, readFileSync(join(root, relative)).toString('base64'));
  }
  return files;
}

it('keeps unrelated production assets unchanged after a Configuration edit', () => {
  const root = mkdtempSync(join(tmpdir(), 'openhop-build-stability-'));
  const compile = (name: string, variant = '') => {
    const destination = join(root, name);
    execFileSync(process.execPath, ['--input-type=module', '-e', buildScript, destination, variant], {
      env: { ...process.env, NODE_ENV: 'production' },
    });
    const files = snapshot(destination);
    expect(files.has('frontend-build.json')).toBe(true);
    const manifest = JSON.parse(readFileSync(join(destination, 'frontend-build.json'), 'utf8'));
    const assets = new Map(files);
    assets.delete('frontend-build.json');
    expect(manifest.files).toEqual(Object.fromEntries([...assets].map(([path, content]) => [
      path, createHash('sha256').update(Buffer.from(content, 'base64')).digest('hex'),
    ])));
    expect(manifest.source.commit).toBe(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
    expect(manifest.source.repository).toBe('https://github.com/Imperator4422/openHop_RepeaterUI');
    expect(manifest.source.dirty ?? false).toBe(execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '');
    // The provenance must change with the asset checksums; compare chunks separately.
    files.delete('frontend-build.json');
    return files;
  };

  try {
    const before = compile('before');
    const textAssets = [...before.entries()]
      .filter(([path]) => /\.(html|css|js)$/.test(path))
      .map(([, content]) => Buffer.from(content, 'base64').toString('utf8'))
      .join('\n');
    expect(textAssets).not.toMatch(/fonts\.(googleapis|gstatic)\.com|unpkg\.com\/leaflet/);
    const fontFaces = [...textAssets.matchAll(/@font-face\s*\{[^}]*\}/g)].map(match => match[0]);
    expect(before.has('assets/inter-LICENSE.txt')).toBe(true);
    expect(before.has('assets/michroma-LICENSE.txt')).toBe(true);
    for (const family of ['Inter Variable', 'Michroma']) {
      const faces = fontFaces.filter(face => face.includes(`font-family:${family}`));
      expect(faces.length, `Missing ${family} font faces`).toBeGreaterThan(0);
      for (const face of faces) {
        const urls = [...face.matchAll(/url\(["']?([^)"']+)["']?\)/g)].map(match => match[1]);
        expect(urls.length).toBeGreaterThan(0);
        for (const url of urls) {
          expect(url).toMatch(/^\/assets\/.+\.woff2?$/);
          expect(before.has(url.slice(1)), `Missing font asset: ${url}`).toBe(true);
        }
      }
    }
    expect(compile('identical')).toEqual(before);

    // A failed build must not relabel output left by a previous source revision.
    const previousManifestPath = join(root, 'before', 'frontend-build.json');
    const previousManifest = JSON.parse(readFileSync(previousManifestPath, 'utf8'));
    previousManifest.source.commit = '0'.repeat(40);
    const previousManifestText = JSON.stringify(previousManifest);
    writeFileSync(previousManifestPath, previousManifestText);
    expect(() => compile('before', 'broken')).toThrow();
    expect(readFileSync(previousManifestPath, 'utf8')).toBe(previousManifestText);

    const after = compile('edited', 'probe');
    const dependencyEdit = compile('dependency', 'dependency');
    expect(dependencyEdit).not.toEqual(before);
    for (const variant of [after, dependencyEdit]) {
      for (const [path, content] of before) {
        if (/\.(js|css)$/.test(path) && variant.has(path)) {
          expect(variant.get(path), `Cached asset changed without a new filename: ${path}`).toBe(content);
        }
      }
    }
    const paths = new Set([...before.keys(), ...after.keys()]);
    const changed = [...paths].filter(path => before.get(path) !== after.get(path));
    expect(changed).toContain('index.html');
    expect(changed.filter(path => !['index.html', 'importmap.json'].includes(path) && !/^assets\/Configuration-.*\.(js|css)$/.test(path)))
      .toEqual([]);
    expect(changed.some(path => /^assets\/Configuration-.*\.js$/.test(path))).toBe(true);
    console.info('Identical build: 0 changed files. Configuration edit:', changed);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 60_000);
