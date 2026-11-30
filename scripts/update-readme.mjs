import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const START_MARKER = '<!-- START_AUTOMATED_PROJECTS -->';
export const END_MARKER = '<!-- END_AUTOMATED_PROJECTS -->';

const OWNER = 'nirmalhk7';
const API = 'https://api.github.com';
const WEB = 'https://github.com';
const projects = [
  { repo: 'atskit', name: 'ATSKit', releaseAsset: /\.whl$/ },
  { repo: 'thor', name: 'Thor', releaseAsset: /\.(?:dmg|zip)$/ },
  // Add reviewed, substantive PRs here. GitHub confirms the merge and attribution.
  {
    repo: 'basera', name: 'Basera', branch: 'main', pull: 9,
    change: 'Consolidate geocoding, shared caching, and map layer configuration',
  },
  {
    repo: 'whirlwind', name: 'Whirlwind', branch: 'main', pull: 87,
    change: 'Trace delivered Git changes back to approvals and verification',
  },
];

function utcDay(value, repo) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) {
    throw new Error('Expected a GitHub event timestamp for ' + repo + '.');
  }
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== value.replace('Z', '.000Z')) {
    throw new Error('Invalid GitHub event timestamp for ' + repo + '.');
  }
  return value.slice(0, 10);
}

async function fetchEvidence(project, fetcher) {
  const repo = OWNER + '/' + project.repo;
  const endpoint = project.pull ? 'pulls/' + project.pull : 'releases/latest';
  const response = await fetcher(API + '/repos/' + repo + '/' + endpoint, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'nirmalhk7-profile-readme-updater',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error('GitHub evidence lookup for ' + repo + ' returned HTTP ' + response.status + '.');
  }
  const data = await response.json();

  if (project.pull) {
    if (data?.number !== project.pull || data.merged !== true
        || data.base?.ref !== project.branch || data.base?.repo?.full_name !== repo
        || data.base.repo.private !== false || data.user?.type !== 'User'
        || data.user?.login !== OWNER) {
      throw new Error('Expected a public, merged ' + OWNER + ' PR for ' + repo + '#' + project.pull + '.');
    }
    return {
      day: utcDay(data.merged_at, repo),
      url: WEB + '/' + repo + '/pull/' + project.pull,
      text: project.change + ' (#' + project.pull + ')',
      name: project.name,
    };
  }

  // Only use a version tag from the release payload. Titles, bodies, and URLs
  // are ignored. A published installer or package is evidence even if CI cut it.
  const tag = data?.tag_name;
  if (data?.draft !== false || data.prerelease !== false || typeof tag !== 'string'
      || !/^v?\d+\.\d+\.\d+(?:\+[A-Za-z0-9.-]+)?$/.test(tag)
      || !Array.isArray(data.assets)
      || !data.assets.some((asset) => asset?.state === 'uploaded'
        && typeof asset.name === 'string' && project.releaseAsset.test(asset.name))) {
    throw new Error('Expected a published version with a downloadable artifact for ' + repo + '.');
  }
  return {
    day: utcDay(data.published_at, repo),
    url: WEB + '/' + repo + '/releases/tag/' + encodeURIComponent(tag),
    text: 'Release ' + tag,
    name: project.name,
  };
}

function replaceGeneratedSection(readme, generatedContent) {
  const start = readme.indexOf(START_MARKER);
  const end = readme.indexOf(END_MARKER);
  if (start === -1 || end === -1 || end < start
      || start !== readme.lastIndexOf(START_MARKER) || end !== readme.lastIndexOf(END_MARKER)) {
    throw new Error('README.md must contain one ordered pair of automated project markers.');
  }
  return readme.slice(0, start + START_MARKER.length)
    + '\n\n' + generatedContent + '\n\n' + readme.slice(end);
}

export async function updateReadme(readmePath, fetcher = fetch) {
  const readme = await readFile(readmePath, 'utf8');
  const entries = await Promise.all(projects.map((project) => fetchEvidence(project, fetcher)));
  entries.sort((left, right) => right.day.localeCompare(left.day, 'en')
    || left.name.localeCompare(right.name, 'en'));
  const generatedContent = [
    '## Public work ledger',
    '',
    'Updated daily from GitHub with stable releases and selected merged changes.',
    '',
    ...entries.map(({ day, name, text, url }) => '- ' + day + ' · **' + name + '** · [' + text + '](' + url + ')'),
  ].join('\n');

  const updated = replaceGeneratedSection(readme, generatedContent);
  if (updated === readme) {
    return false;
  }
  await writeFile(readmePath, updated);
  return true;
}

const invokedScript = process.argv[1] && pathToFileURL(process.argv[1]).href;
if (import.meta.url === invokedScript) {
  updateReadme(process.env.README_PATH || 'README.md').then((changed) => {
    console.log(changed ? 'Updated README work ledger.' : 'README work ledger is current.');
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
