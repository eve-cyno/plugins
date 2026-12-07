// tools/lib/prrun.mjs: the check run of a pull request head (plugins-flow plan, task T2). Reads, with the agents' token through gh,
// the newest check.yml run of head <H> for pull request <n>, the conclusions of the jobs of that run's latest attempt, and the base
// line that run's `checks` job printed in its "Write the base tree" step. It feeds a merge gate (tools/auto-merge.mjs), so every
// shape it does not expect is an { error }, never a guess and never an exception.
//
// The job log, as measured on a real run of eve-cyno/plugins (2026-12-07, gh 2.106.0):
// - GET repos/eve-cyno/plugins/actions/jobs/<id>/logs answers with a redirect, which gh api follows: the log text arrives on stdout.
// - gh refuses an answer holding terminal escape sequences (exit 1, nothing on stdout) unless --allow-escape-sequences is given; a
//   job log always holds them, because the runner echoes each step's script in ESC[36;1m ... ESC[0m.
// - The log starts with a UTF-8 BOM; every line starts with an ISO timestamp and one space.
// - A step's name is not in the log. A `run:` step's section starts with `##[group]Run <first line of its script>`, then the script,
//   one echoed line each, `shell: ...`, `##[endgroup]`, then the step's output. So the base-tree section is found by its script:
//   the header `##[group]Run set -euo pipefail` whose echoed script holds the base-tree.mjs call and the echo of the base line
//   (.github/workflows/check.yml, job checks). It must occur exactly once; it ends at the next `##[group]` line or the log's end.
// - The base line is `base <40-hex>, head <40-hex>` (the head there is the merge commit GitHub made, not <H>), exactly once.
import { REPO, getAll, oneLine, runGh, HOST } from './github.mjs';

const HEX40 = /^[0-9a-f]{40}$/;
const BASE_LINE = /^base ([0-9a-f]{40}), head ([0-9a-f]{40})$/;
const STAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z(?: |$)/;
const SGR = /\x1b\[[0-9;]*m/g;
/** The base-tree step's section header and two of its echoed script lines (a test holds them to .github/workflows/check.yml). */
export const HEADER = '##[group]Run set -euo pipefail';
export const SCRIPT_MARKS = Object.freeze([
  'node tools/base-tree.mjs --rev "$base" --out "$RUNNER_TEMP/base"',
  'echo "base $base, head $(git rev-parse HEAD)"',
]);
const WORKFLOW_PATH = '.github/workflows/check.yml';
const CHECKS = 'checks';
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isId = (v) => Number.isSafeInteger(v) && v > 0;

/**
 * The base commit of a `checks` job log's text: { base } or { error }. Only the "Write the base tree" section counts (see the
 * header comment); a base line in any other step is not read.
 */
export function baseFromLog(text) {
  if (typeof text !== 'string') return { error: 'the log is not text' };
  const body = text.startsWith('\uFEFF') ? text.slice(1) : text;
  if (body === '') return { error: 'the log is empty' };
  const raw = body.split('\n');
  if (raw.at(-1) === '') raw.pop();
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    const m = STAMP.exec(raw[i]);
    if (!m) return { error: `log line ${i + 1} has no timestamp` };
    lines.push(raw[i].slice(m[0].length));
  }
  // The runner masks a secret's value as *** wherever it appears, a script's group header included; a masked header could hide which
  // step a section belongs to, so a log with one is not read.
  const masked = lines.findIndex((l) => l.startsWith('##[group]Run ') && l.includes('***'));
  if (masked >= 0) return { error: `log line ${masked + 1}: a step header holds *** (a masked value)` };
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== HEADER) continue;
    const end = lines.indexOf('##[endgroup]', i + 1);
    if (end < 0) continue;
    const script = lines.slice(i + 1, end).map((l) => l.replace(SGR, ''));
    if (!SCRIPT_MARKS.every((s) => script.includes(s))) continue;
    let stop = end + 1;
    while (stop < lines.length && !lines[stop].startsWith('##[group]')) stop++;
    sections.push(lines.slice(end + 1, stop));
  }
  if (sections.length !== 1) return { error: `${sections.length} base-tree sections in the checks log, expected exactly 1` };
  const found = sections[0].map((l) => BASE_LINE.exec(l)).filter(Boolean);
  if (found.length !== 1) return { error: `${found.length} base lines in the base-tree section, expected exactly 1` };
  return { base: found[0][1] };
}

/** Checks one run of the runs list; returns an error text or null. */
function runProblem(r, head) {
  if (!isObj(r)) return 'a run is not an object';
  if (!isId(r.id)) return 'a run has no numeric id';
  const at = `run ${r.id}`;
  if (r.path !== WORKFLOW_PATH) return `${at}: path is ${oneLine(r.path)}, not ${WORKFLOW_PATH}`;
  if (r.event !== 'pull_request') return `${at}: event is ${oneLine(r.event)}, not pull_request`;
  if (r.head_sha !== head) return `${at}: head_sha is not the requested head`;
  if (!isId(r.run_attempt)) return `${at}: run_attempt is not a positive integer`;
  if (typeof r.created_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(r.created_at) || Number.isNaN(Date.parse(r.created_at))) {
    return `${at}: created_at is not a time`;
  }
  if (!Array.isArray(r.pull_requests) || !r.pull_requests.every((p) => isObj(p) && isId(p.number))) return `${at}: pull_requests is not a list of numbered pull requests`;
  if (!isObj(r.head_repository) || typeof r.head_repository.full_name !== 'string') return `${at}: the head repository is missing`;
  return null;
}

/**
 * The newest check.yml run of head `head` for pull request `pr`: { runId, jobs: { name: conclusion }, base } or { error }. `jobs`
 * holds every job of the run's latest attempt (a conclusion is null while a job is not completed); `base` is the base commit that
 * the `checks` job printed, or null when that job did not succeed (its log is then not read). Never rejects.
 */
export async function prRun({ pr, head, env } = {}) {
  if (!isId(pr)) return { error: 'the pull request is not a positive integer' };
  if (typeof head !== 'string' || !HEX40.test(head)) return { error: 'the head is not 40 lower-case hex' };
  const opts = { env };

  const runsAt = `repos/${REPO}/actions/workflows/check.yml/runs?event=pull_request&head_sha=${head}&per_page=100`;
  const runs = await getAll(runsAt, 'workflow_runs', opts);
  if (runs.error) return { error: runs.error };
  if (runs.items.length === 0) return { error: `no check.yml run of head ${head}` };
  for (const r of runs.items) {
    const p = runProblem(r, head);
    if (p) return { error: p };
  }
  const time = (r) => Date.parse(r.created_at);
  const newest = Math.max(...runs.items.map(time));
  const top = runs.items.filter((r) => time(r) === newest);
  if (top.length !== 1) return { error: `${top.length} newest runs of head ${head} have the same created_at` };
  const run = top[0];
  if (!run.pull_requests.some((p) => p.number === pr)) return { error: `the newest run ${run.id} of head ${head} does not list pull request ${pr}` };
  if (run.head_repository.full_name !== REPO) return { error: `run ${run.id}: the head repository is ${oneLine(run.head_repository.full_name)}, not ${REPO}` };

  const jobsAt = `repos/${REPO}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`;
  const list = await getAll(jobsAt, 'jobs', opts);
  if (list.error) return { error: list.error };
  for (const j of list.items) {
    if (!isObj(j) || !isId(j.id)) return { error: `run ${run.id}: a job has no numeric id` };
    const at = `run ${run.id} job ${j.id}`;
    if (typeof j.name !== 'string' || j.name === '') return { error: `${at}: the job has no name` };
    if (j.run_id !== run.id) return { error: `${at}: run_id is not ${run.id}` };
    if (j.run_attempt !== run.run_attempt) return { error: `${at}: run_attempt is not ${run.run_attempt}` };
    if (j.head_sha !== head) return { error: `${at}: head_sha is not the requested head` };
    if (typeof j.status !== 'string') return { error: `${at}: the job has no status` };
    const done = j.status === 'completed';
    if (done ? typeof j.conclusion !== 'string' || j.conclusion === '' : j.conclusion !== null) {
      return { error: `${at}: status ${oneLine(j.status)} with conclusion ${oneLine(j.conclusion)}` };
    }
  }
  const named = list.items.filter((j) => j.name === CHECKS);
  if (named.length === 0) return { error: `run ${run.id}: no job named ${CHECKS}` };
  if (named.length !== 1) return { error: `run ${run.id}: ${named.length} jobs named ${CHECKS}` };
  const names = list.items.map((j) => j.name);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) return { error: `run ${run.id}: two jobs named ${oneLine(dup)}` };
  // fromEntries makes own properties only, so no job name can reach the prototype
  const jobs = Object.fromEntries(list.items.map((j) => [j.name, j.conclusion]));
  const checks = named[0];
  if (checks.status !== 'completed') return { error: `run ${run.id}: the ${CHECKS} job is ${oneLine(checks.status)}` };
  // A checks job that did not succeed (skipped, cancelled, failed before its base-tree step) may have no log or no base line; its
  // conclusion is the answer, and no base is read.
  if (checks.conclusion !== 'success') return { runId: run.id, jobs, base: null };

  const logAt = `repos/${REPO}/actions/jobs/${checks.id}/logs`;
  const g = await runGh(['api', `--hostname=${HOST}`, '--method=GET', '--allow-escape-sequences',
    '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2022-11-28', logAt], { env, encoding: 'buffer' });
  if (g.error) return { error: `${logAt}: ${g.error}` };
  if (g.code !== 0) return { error: `${logAt}: gh api exited ${g.code}: ${oneLine(g.stderr)}` };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(g.stdout); } catch { return { error: `${logAt}: the log is not UTF-8` }; }
  const b = baseFromLog(text);
  if (b.error) return { error: `run ${run.id}: ${b.error}` };
  return { runId: run.id, jobs, base: b.base };
}
