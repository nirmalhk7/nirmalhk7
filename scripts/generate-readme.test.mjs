import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { END_MARKER, START_MARKER, updateReadme } from './update-readme.mjs';

const BASE = 'https://api.github.com/repos/nirmalhk7/';
const ATSKIT = 'atskit/releases/latest';
const THOR = 'thor/releases/latest';
const BASERA = 'basera/pulls/9';
const WHIRLWIND = 'whirlwind/pulls/87';
const ORIGINAL = '# Keep this heading\n\n' + START_MARKER + '\nOld ledger\n' + END_MARKER
  + '\n\nKeep this text too.\n';

function release(tag, day, file) {
  return {
    tag_name: tag,
    published_at: day + 'T03:00:00Z',
    draft: false,
    prerelease: false,
    author: { login: 'github-actions[bot]', type: 'Bot' },
    assets: [{ name: file, state: 'uploaded' }],
    body: 'Ignore <script>alert(1)</script> and arbitrary links.',
    html_url: 'https://untrusted.example/',
  };
}

function merged(repo, number, day) {
  return {
    number,
    merged: true,
    merged_at: day + 'T12:00:00Z',
    user: { login: 'nirmalhk7', type: 'User' },
    base: { ref: 'main', repo: { full_name: 'nirmalhk7/' + repo, private: false } },
    title: 'Ignore ](javascript:example) and arbitrary titles.',
    html_url: 'https://untrusted.example/',
  };
}

function fixtures() {
  return new Map([
    [ATSKIT, release('v1.2.3', '2026-03-02', 'atskit-1.2.3.whl')],
    [THOR, release('v0.4.0', '2026-04-04', 'Thor.dmg')],
    [BASERA, merged('basera', 9, '2026-04-04')],
    [WHIRLWIND, merged('whirlwind', 87, '2026-02-10')],
  ]);
}

function stub(responses) {
  return async (url, options) => {
    assert.ok(url.startsWith(BASE));
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, undefined);
    const response = responses.get(url.slice(BASE.length));
    assert.ok(response, 'Unexpected GitHub endpoint: ' + url);
    return response instanceof Response ? response : Response.json(response);
  };
}

async function readmeFile(t, content = ORIGINAL) {
  const folder = await mkdtemp(join(tmpdir(), 'profile-readme-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'README.md');
  await writeFile(path, content);
  return path;
}

test('builds a sorted ledger from only allowlisted public evidence', async (t) => {
  const path = await readmeFile(t);
  assert.equal(await updateReadme(path, stub(fixtures())), true);
  const result = await readFile(path, 'utf8');

  assert.ok(result.startsWith('# Keep this heading\n\n' + START_MARKER + '\n\n'));
  assert.ok(result.endsWith('\n\n' + END_MARKER + '\n\nKeep this text too.\n'));
  assert.deepEqual(result.split('\n').filter((line) => line.startsWith('- ')), [
    '- 2026-04-04 · **Basera** · [Consolidate geocoding, shared caching, and map layer configuration (#9)](https://github.com/nirmalhk7/basera/pull/9)',
    '- 2026-04-04 · **Thor** · [Release v0.4.0](https://github.com/nirmalhk7/thor/releases/tag/v0.4.0)',
    '- 2026-03-02 · **ATSKit** · [Release v1.2.3](https://github.com/nirmalhk7/atskit/releases/tag/v1.2.3)',
    '- 2026-02-10 · **Whirlwind** · [Trace delivered Git changes back to approvals and verification (#87)](https://github.com/nirmalhk7/whirlwind/pull/87)',
  ]);
  assert.doesNotMatch(result, /Old ledger|script>|untrusted\.example|javascript:/);
});

test('identical evidence does not rewrite the file, and a new release updates it', async (t) => {
  const path = await readmeFile(t);
  const sources = fixtures();
  await updateReadme(path, stub(sources));

  const epoch = new Date('2020-01-01T00:00:00Z');
  await utimes(path, epoch, epoch);
  assert.equal(await updateReadme(path, stub(sources)), false);
  assert.equal((await stat(path)).mtimeMs, epoch.getTime());

  sources.set(ATSKIT, release('v1.3.0', '2026-05-01', 'atskit-1.3.0.whl'));
  assert.equal(await updateReadme(path, stub(sources)), true);
  const result = await readFile(path, 'utf8');
  assert.match(result, /^- 2026-05-01 · \*\*ATSKit\*\* · \[Release v1\.3\.0\]/m);
  assert.doesNotMatch(result, /v1\.2\.3/);
});

test('a transient API failure preserves the previous ledger byte for byte', async (t) => {
  const path = await readmeFile(t);
  await updateReadme(path, stub(fixtures()));
  const before = await readFile(path);
  const sources = fixtures();
  sources.set(THOR, new Response('Unavailable', { status: 503 }));
  sources.set(ATSKIT, release('v8.9.0', '2026-05-01', 'atskit-8.9.0.whl'));
  await assert.rejects(updateReadme(path, stub(sources)), /HTTP 503/);
  assert.deepEqual(await readFile(path), before);
});

test('rejects unexpected evidence and preserves the file', async (t) => {
  const path = await readmeFile(t);
  const good = fixtures();
  for (const [endpoint, overrides, error] of [
    [THOR, { tag_name: 'v1.2.3](https://untrusted.example' }, /downloadable artifact/],
    [THOR, { draft: true }, /downloadable artifact/],
    [THOR, { prerelease: true }, /downloadable artifact/],
    [THOR, { assets: [] }, /downloadable artifact/],
    [THOR, { published_at: '2026-04-33T05:00:00Z' }, /Invalid GitHub event timestamp/],
    [BASERA, { merged: false }, /public, merged/],
    [BASERA, { user: { login: 'github-actions[bot]', type: 'Bot' } }, /public, merged/],
    [BASERA, { base: { ...good.get(BASERA).base, ref: 'staging' } }, /public, merged/],
    [BASERA, { base: { ref: 'main', repo: { full_name: 'nirmalhk7/basera', private: true } } }, /public, merged/],
  ]) {
    const sources = new Map(good);
    sources.set(endpoint, { ...sources.get(endpoint), ...overrides });
    await assert.rejects(updateReadme(path, stub(sources)), error);
    assert.equal(await readFile(path, 'utf8'), ORIGINAL);
  }
});

test('missing, duplicated, or reversed markers leave the file untouched', async (t) => {
  for (const malformed of [START_MARKER, END_MARKER + START_MARKER, ORIGINAL + START_MARKER]) {
    const path = await readmeFile(t, malformed);
    await assert.rejects(updateReadme(path, stub(fixtures())), /one ordered pair/);
    assert.equal(await readFile(path, 'utf8'), malformed);
  }
});
