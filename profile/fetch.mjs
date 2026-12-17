// Pulls real numbers from the GitHub GraphQL API into profile/data.json.
// Token: GITHUB_TOKEN (Actions) or GH_TOKEN. Never invents numbers: on failure
// it keeps the previous data.json untouched.
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf8'));
const dataFile = path.join(dir, 'data.json');
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) { console.error('fetch: set GITHUB_TOKEN'); process.exit(1); }

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors || json));
  return json.data;
}

const userQ = `query($login:String!){ user(login:$login){
  login name createdAt followers{totalCount}
  contributionsCollection{
    totalCommitContributions totalPullRequestContributions totalIssueContributions
    totalPullRequestReviewContributions restrictedContributionsCount
    contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } }
  }
}}`;

const reposQ = `query($login:String!,$after:String){ user(login:$login){
  repositories(ownerAffiliations:OWNER, isFork:false, first:100, after:$after){
    pageInfo{ hasNextPage endCursor }
    nodes{ name description url isPrivate stargazerCount pushedAt
      primaryLanguage{ name }
      languages(first:12, orderBy:{field:SIZE, direction:DESC}){ edges{ size node{ name } } } }
  }
}}`;

let previous = null;
try { previous = JSON.parse(await readFile(dataFile, 'utf8')); } catch {}

try {
  const { user } = await gql(userQ, { login: cfg.username });
  const repos = [];
  for (let after = null; ;) {
    const d = await gql(reposQ, { login: cfg.username, after });
    const r = d.user.repositories;
    repos.push(...r.nodes);
    if (!r.pageInfo.hasNextPage) break;
    after = r.pageInfo.endCursor;
  }
  const own = repos.filter(r => !cfg.excludeRepos.includes(r.name));
  const pub = own.filter(r => !r.isPrivate);

  // Languages: bytes summed per language, names of private repos never leave this script.
  let languages;
  const sawPrivate = own.some(r => r.isPrivate);
  const pool = cfg.privateLanguages ? own : pub;
  if (cfg.privateLanguages && !sawPrivate && previous?.languages?.length) {
    languages = previous.languages; // token cannot see private repos: keep last full picture
  } else {
    const bytes = {};
    for (const r of pool) for (const e of r.languages.edges) bytes[e.node.name] = (bytes[e.node.name] || 0) + e.size;
    const total = Object.values(bytes).reduce((a, b) => a + b, 0) || 1;
    languages = Object.entries(bytes).sort((a, b) => b[1] - a[1]).map(([name, b]) => ({ name, pct: b / total }));
  }

  const days = user.contributionsCollection.contributionCalendar.weeks.flatMap(w => w.contributionDays)
    .map(d => ({ date: d.date, count: d.contributionCount }));

  // Projects: "repo" (own) or "owner/repo" (any public repo, e.g. an organization's).
  const specs = cfg.projects.map(p => (p.includes('/') ? p : `${cfg.username}/${p}`).split('/'));
  const projQ = `query{ ${specs.map(([o, n], i) => `p${i}: repository(owner:${JSON.stringify(o)}, name:${JSON.stringify(n)}){
    nameWithOwner name description url isPrivate stargazerCount pushedAt primaryLanguage{ name } }`).join('\n')} }`;
  const pd = specs.length ? await gql(projQ, {}) : {};
  const projects = specs.map((_, i) => pd[`p${i}`]).filter(r => r && !r.isPrivate).map(r => ({
    name: r.nameWithOwner.startsWith(cfg.username + '/') ? r.name : r.nameWithOwner,
    description: r.description || '', url: r.url, stars: r.stargazerCount,
    language: r.primaryLanguage?.name || '', pushedAt: r.pushedAt,
  }));

  const c = user.contributionsCollection;
  const data = {
    sample: false,
    fetchedAt: new Date().toISOString(),
    login: user.login,
    joined: user.createdAt,
    followers: user.followers.totalCount,
    stats: {
      contributions: c.contributionCalendar.totalContributions,
      commits: c.totalCommitContributions,
      pullRequests: c.totalPullRequestContributions,
      issues: c.totalIssueContributions,
      repos: pub.length,
      stars: pub.reduce((a, r) => a + r.stargazerCount, 0),
    },
    days,
    languages,
    projects,
  };
  await writeFile(dataFile, JSON.stringify(data, null, 2) + '\n');
  console.log(`fetch: ${data.stats.contributions} contributions, ${languages.length} languages, ${projects.length} projects`);
} catch (err) {
  console.error('fetch failed, keeping previous data.json:', err.message);
  process.exit(previous ? 0 : 1);
}
