// tools/lib/wfrules.mjs: the static rules C-WF1 to C-WF13 over .github/workflows (plan task 1.8, sections 3.4, 4.2, 4.3, 6.4 and 8).
// Each rule takes the loaded workflows and returns its problems, one line each; an empty list is a pass. The workflows are read with
// the strict subset reader of yamlsub.mjs, so a file this code cannot read the way GitHub does fails every rule. The rules read the
// files only; they run nothing.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseYaml } from './yamlsub.mjs';

/** The three workflows and their only triggers (C-WF1). */
export const TRIGGERS = Object.freeze({
  'check.yml': ['pull_request'],
  'publish.yml': ['workflow_dispatch'],
  'resign.yml': ['schedule', 'workflow_dispatch'],
});
const SIGNING = ['publish.yml', 'resign.yml'];
const FORBIDDEN_TRIGGERS = ['pull_request_target', 'workflow_run', 'issue_comment'];
export const KEYS_DIR = 'vendor/eve-cyno-host/host/src/keys';
const SHA_EXPR = '${{ github.sha }}';

/** The first step of every job of publish.yml and resign.yml (C-WF9): a re-run, even of failed jobs only, never signs or uploads. */
export const GUARD_STEP = Object.freeze({
  name: 'Refuse a re-run',
  run: '[ "${GITHUB_RUN_ATTEMPT:-}" = 1 ] || { echo "::error::this is attempt ${GITHUB_RUN_ATTEMPT:-?} of the run; a re-run never builds, signs or uploads: dispatch a new run"; exit 1; }\n',
});

/** The second step of publish.yml's build and resign.yml's head (C-WF9): the run's one commit is still the head of main. */
export const MAIN_HEAD_STEP = Object.freeze({
  name: 'Check that the run is on the head of main',
  run: [
    'set -euo pipefail',
    'fail() { echo "::error::$1"; exit 1; }',
    '[ "${GITHUB_REF:-}" = refs/heads/main ] || fail "this workflow runs only on main, not on ${GITHUB_REF:-no ref}"',
    '[[ "${GITHUB_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || fail "the run names no commit"',
    'head=$(git ls-remote --exit-code "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY.git" refs/heads/main | cut -f1) || fail "the head of main could not be read"',
    '[ "$head" = "$GITHUB_SHA" ] || fail "the run\'s commit $GITHUB_SHA is no longer the head of main ($head): dispatch a new run"',
    'echo "commit $GITHUB_SHA is the head of main"',
  ].join('\n') + '\n',
});

const SECRET_ENV = Object.freeze({ MINISIGN_INDEX_KEY: 'index', MINISIGN_INDEX_PASSWORD: 'index', R2_ACCESS_KEY_ID: 'mirror', R2_SECRET_ACCESS_KEY: 'mirror' });
const VAR_ENV = Object.freeze({ R2_ACCOUNT_ID: 'mirror', R2_BUCKET: 'mirror' });
/**
 * C-WF5: the contexts that hold values only some jobs may read, with their names and what a read of one is called. Each pattern
 * finds every read of the context: GitHub reads a context name in any case (Secrets, VARS) and skips whitespace between tokens, so
 * the name in any case is a read, and only `<context>.<NAME>` with nothing between the three reads one value by its name.
 */
const VALUE_CONTEXTS = Object.freeze([['secrets', SECRET_ENV, 'secret'], ['vars', VAR_ENV, 'variable']]
  .map(([ctx, table, kind]) => Object.freeze({ ctx, table, kind, re: new RegExp(`\\b${ctx}\\b(?:\\.([A-Za-z_][A-Za-z0-9_]*))?`, 'gi') })));
const JOB_ENV = Object.freeze({ 'publish.yml': { sign: 'index', upload: 'mirror' }, 'resign.yml': { sign: 'index', upload: 'mirror' } });
const ACTIONS_READ = Object.freeze({ 'publish.yml': ['build', 'upload'], 'resign.yml': ['upload'] });
const ARTIFACT_DAYS = Object.freeze({ head: '90', signature: '90', catalog: '90', 'archives.json': '35', 'test-key': '35' });
const SIGN_NEEDS = Object.freeze({ 'publish.yml': 'build', 'resign.yml': 'head' });
const SIGN_KEYS = ['env', 'environment', 'if', 'needs', 'permissions', 'runs-on', 'steps', 'timeout-minutes'];
const NO_CODE_RE = /\b(npm|npx|node|aws|corepack|yarn|pnpm)\b/;
const PIN_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?@[0-9a-f]{40}$/;
/** A `uses:` line as C-WF2 wants it written: the action, its 40-hex commit and the release tag as a trailing comment. */
const USES_LINE_RE = /^ *(?:- +)?uses: +([A-Za-z0-9-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_./-]+)?)@([0-9a-f]{40}) +# (v[0-9]+\.[0-9]+\.[0-9]+)$/;
/**
 * publish.yml upload's if (C-WF8): build succeeded. Upload no longer needs sign or sign-test, so the approvals of index and mirror are
 * asked at the same time; its wait step (C-WF13) fails the job unless the run's sign job (sign-test for target test) succeeded.
 */
export const UPLOAD_IF = "!cancelled() && needs.build.result == 'success'";
/** publish.yml verify's if (C-WF12): upload ran and succeeded, whichever of sign and sign-test was skipped. */
export const VERIFY_IF = "!cancelled() && needs.upload.result == 'success'";
/** The only runner a job may name (C-WF5): GitHub's hosted Ubuntu 24.04, never a self-hosted machine or a label list. */
const RUNNER = 'ubuntu-24.04';
/**
 * C-WF7: the steps of both sign jobs, in order: each step's name and the SHA-256 of the whole step as canonical JSON (mapping keys
 * sorted at every level, see canon), so an added, removed or moved step fails, and so does a changed run, env, with, if or uses.
 * A change to a sign job changes this list in the same commit, and the rules a reviewer runs from a trusted checkout still hold the
 * old list: a pull request cannot change a sign job and its pin together.
 */
const SIGN_STEPS = Object.freeze([
  ['Refuse a re-run', '8ea6e265a2443446ea87f4fddd360381ee7796e64f405200a9720653eea0112c'],
  ['Check out the pinned public keys only', 'cb29b1bbdc7a735b26a9d8e7f6f5838b06fa16e4122d0f253836b766940e668e'],
  ['Check that nothing but the public keys is checked out', '639ad37b784da6761d76deee1a28fde5312203e188284c48204433867af60e4c'],
  ['Download the head', 'fe25c749d019cae6983c395f5a5a2f09511eb2ec2b625c4929c8b5a39922221a'],
  ['Check the head', '8a0d87ce6388f3144fc26c3fe3b6a1cc40b412dc8b9e79b7d89af507691b2174'],
  ["Install minisign (Ubuntu's package)", 'e74c83aee20fa376add918ba57699f7e1852f9a74c1311c9f5cc92bc803e3cd8'],
  ["Check that minisign is Ubuntu's", '9f23bf2c618e9e1e0cd4f348de193d6052ad9c169709d834a06b81cb00051de5'],
  ['Sign with the index key', '120d06026e3722118571fe2949bbba6171d78577f3ea2fa52a593fbe0b9d1107'],
  ['Shred the secret key file', '7276c82848efebf6e90d2632b8a3676ea1a0d5a3b7334d18cf975d1e5fe7e429'],
  ['Verify against the pinned public key', '5d07dbb8daf6499905bc75259a00860baa377ea431026fb0b6aed7582cdeb942'],
  ['Keep the signature (90 days)', 'acb7e8e3707bde5c119117b71dc661f5b452c85c5516274e555f68804d227861'],
].map(Object.freeze));
const PIN_HOW = 'a changed sign job needs its new pin in SIGN_STEPS, tools/lib/wfrules.mjs, read with the change';
/**
 * C-WF12: the jobs whose skip ends a run on purpose, so every job after them may keep GitHub's default if and be skipped with them:
 * resign.yml head (check found no re-sign needed; sign, upload and verify have nothing to do). C-WF10 pins head's if.
 */
const RUN_GATES = Object.freeze({ 'resign.yml': ['head'] });
/**
 * C-WF13: the wait step of each upload job, right after Set up Node (before npm ci and every download): it reads the run's jobs and
 * fails the job unless the run's sign job (sign-test for publish.yml target test) succeeded (tools/publish/wait-sign.mjs, which
 * imports node built-ins and tools/lib/github.mjs only). resign.yml waits 30 minutes, inside its 60-minute upload; publish.yml waits
 * wait-sign's default 45, inside its 120.
 */
export const WAIT_STEP_NAME = 'Wait for the signature';
export const WAIT_RUN = Object.freeze({
  'publish.yml': 'node tools/publish/wait-sign.mjs --run-id "$GITHUB_RUN_ID" --target "$TARGET"',
  'resign.yml': 'node tools/publish/wait-sign.mjs --run-id "$GITHUB_RUN_ID" --target "$TARGET" --timeout-min 30',
});
const WAIT_ENV = Object.freeze({ GH_TOKEN: '${{ github.token }}' });
/** C-WF13: the target each upload job, and so its wait step, names: publish.yml's input, resign.yml production only. */
const UPLOAD_TARGET = Object.freeze({ 'publish.yml': '${{ inputs.target }}', 'resign.yml': 'production' });
/**
 * C-WF13: upload's whole env, key for key: anything more (BASH_ENV, NODE_OPTIONS, ...) could make the wait step exit 0 without
 * reading a job.
 */
const UPLOAD_ENV = Object.freeze({
  'publish.yml': Object.freeze({ TARGET: '${{ inputs.target }}', REPAIR: '${{ inputs.repair }}', HEAD_SHA256: '${{ needs.build.outputs.head_sha256 }}' }),
  'resign.yml': Object.freeze({ TARGET: 'production', HEAD_SHA256: '${{ needs.head.outputs.head_sha256 }}' }),
});
/** C-WF13: the only workflow-level keys of publish.yml and resign.yml (no env, defaults or any other spelling of them). */
const SIGNING_TOP_KEYS = Object.freeze(['concurrency', 'jobs', 'name', 'on', 'permissions', 'run-name']);
/** C-WF13: the only keys of the upload job (no defaults, shell, working-directory, continue-on-error or other spellings). */
const UPLOAD_JOB_KEYS = Object.freeze(['env', 'environment', 'if', 'needs', 'permissions', 'runs-on', 'steps', 'timeout-minutes']);
/** C-WF13: the step keys GitHub knows, written as GitHub reads them; any other key in an upload step is refused (`If:`, ...). */
const STEP_KEYS = Object.freeze(['continue-on-error', 'env', 'id', 'if', 'name', 'run', 'shell', 'timeout-minutes', 'uses', 'with', 'working-directory']);
/**
 * C-WF13: every action upload may use, as its whole `uses` string (owner/repo exactly as written, `@`, the full commit sha).
 * C-WF2 checks only that a pin has the form sha plus `# vX.Y.Z` and that one action has one pin across the files; it holds no
 * sha. These strings are the only place a sha of upload's actions is held, so a changed pin is read here with the change.
 * Every action of a job runs before the job's first step (a JS action's pre: hook, a Dockerfile action's image build, a docker
 * action's pre-entrypoint), so an action anywhere in upload, after the wait too, runs before the wait has read sign.
 */
const UPLOAD_CHECKOUT_USES = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';
const UPLOAD_NODE_USES = 'actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1';
const UPLOAD_ACTIONS = Object.freeze([UPLOAD_CHECKOUT_USES, UPLOAD_NODE_USES, 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333']);
/** C-WF13: upload's checkout and Set up Node, exactly, each with its whole pinned `uses` string. */
const UPLOAD_CHECKOUT = Object.freeze({ name: "Check out the run's commit", uses: UPLOAD_CHECKOUT_USES, with: Object.freeze({ ref: SHA_EXPR, 'persist-credentials': 'false' }) });
const UPLOAD_NODE = Object.freeze({ name: 'Set up Node', uses: UPLOAD_NODE_USES, with: Object.freeze({ 'node-version': '24.15.0' }) });
const isExactUses = (s, want) => isMap(s) && same(sorted(keys(s)), ['name', 'uses', 'with']) && s.name === want.name
  && s.uses === want.uses && isMap(s.with) && same(canon(s.with), canon(want.with));
/**
 * C-WF13: the timeouts of sign and upload. Upload's keeps the wait inside its run time. Sign's counts only its run time, not the
 * time it waits for the index approval, so a late approval can sign a head that upload no longer waits for: that signature is never
 * uploaded, and a new run is dispatched.
 */
const TIMEOUTS = Object.freeze({ 'publish.yml': { sign: '15', upload: '120' }, 'resign.yml': { sign: '15', upload: '60' } });
/**
 * C-WF13: the whole upload job of each file, as SIGN_STEPS pins the sign job. UPLOAD_JOB is everything but its steps, compared as
 * canonical JSON (see canon), so a key, a permission, an environment, a needs spelling or a timeout more or less fails. UPLOAD_STEPS
 * is each step's name and the SHA-256 of the whole step as canonical JSON, in order, so an added, removed or moved step fails, and so
 * does a changed run, env, with, if or uses: the flags upload.mjs and wait-sign.mjs are called with, the artifacts upload downloads
 * and where it puts them. The checks of C-WF13 that read single fields stay, for their messages.
 */
const UPLOAD_JOB = Object.freeze({
  'publish.yml': Object.freeze({
    needs: 'build', if: `\${{ ${UPLOAD_IF} }}`, 'runs-on': RUNNER, 'timeout-minutes': '120', environment: 'mirror',
    permissions: Object.freeze({ contents: 'read', actions: 'read' }), env: UPLOAD_ENV['publish.yml'],
  }),
  'resign.yml': Object.freeze({
    needs: 'head', 'runs-on': RUNNER, 'timeout-minutes': '60', environment: 'mirror',
    permissions: Object.freeze({ contents: 'read', actions: 'read' }), env: UPLOAD_ENV['resign.yml'],
  }),
});
const UPLOAD_STEPS = Object.freeze({
  'publish.yml': Object.freeze([
    ['Refuse a re-run', '8ea6e265a2443446ea87f4fddd360381ee7796e64f405200a9720653eea0112c'],
    ["Check out the run's commit", '257ab61338628698279724ef0f5a25b5546914bfad0673922994a941ab36fbf8'],
    ['Set up Node', '17028e25c7bc3a02f7277be78d376b830a1a4302353c7e35fe29c5210a28ea93'],
    ['Wait for the signature', '612c2ded3bc61b4b791be2e87066d96a36b0a0f50d8e79b3bb6a4f1a9226ff30'],
    ['Install the pinned dependencies', 'f804a75c2a9e0a44c9aa6ba95309aefd85afa66c5c5eea2a2798bc92b2dbb97b'],
    ['Check the vendored host modules', '60dc36a0e7692502576a5e8145f2bb6b7a702f471b525c8e5b3820a7213b8496'],
    ['Download the head', 'c4e5f8fea5b930452ec53db9a59b618ea15896163137a3c1fa0801eadc07c359'],
    ['Download the signature', '55ac6c4a8bf32237f04fc48dc8bb0eb875c66395a55b614368857604bf946e24'],
    ['Download the catalog', '84b6033e8d6c36d7c6764282375fb7dce672a70b8a2f541f75933763ea6ae3a4'],
    ['Download the archive list', 'ab5b060a251d5958cdfbfc3ff407b3c7a292924246bcbaf66fc42ea29df9f0cf'],
    ['Download the throwaway public key (target test)', 'c8f15b443271876981abb9bc165120a019ae72d2e65a4b92cfcd67be521b2359'],
    ['Check the head again', '76d17c055d00362c7a1da46f12b5050fd9cbdc7b1a8577a22e77c53afdceb213'],
    ['Upload to the mirror (create-only archives and catalog, then compare-and-swap of the signature and the head)', '8d0dbb92d975918d37fb45c5d3aac225ab3f00f0140943aa0503d770622f3aed'],
  ].map(Object.freeze)),
  'resign.yml': Object.freeze([
    ['Refuse a re-run', '8ea6e265a2443446ea87f4fddd360381ee7796e64f405200a9720653eea0112c'],
    ["Check out the run's commit", '257ab61338628698279724ef0f5a25b5546914bfad0673922994a941ab36fbf8'],
    ['Set up Node', '17028e25c7bc3a02f7277be78d376b830a1a4302353c7e35fe29c5210a28ea93'],
    ['Wait for the signature', 'ccf16d897e4cc905642d244ca04467f2786ae9ac609f3dc821ad01740ee73e6e'],
    ['Install the pinned dependencies', 'f804a75c2a9e0a44c9aa6ba95309aefd85afa66c5c5eea2a2798bc92b2dbb97b'],
    ['Check the vendored host modules', '60dc36a0e7692502576a5e8145f2bb6b7a702f471b525c8e5b3820a7213b8496'],
    ['Download the head', 'c4e5f8fea5b930452ec53db9a59b618ea15896163137a3c1fa0801eadc07c359'],
    ['Download the signature', '55ac6c4a8bf32237f04fc48dc8bb0eb875c66395a55b614368857604bf946e24'],
    ['Download the catalog', '84b6033e8d6c36d7c6764282375fb7dce672a70b8a2f541f75933763ea6ae3a4'],
    ['Download the archive list', 'ab5b060a251d5958cdfbfc3ff407b3c7a292924246bcbaf66fc42ea29df9f0cf'],
    ['Check the head again', '76d17c055d00362c7a1da46f12b5050fd9cbdc7b1a8577a22e77c53afdceb213'],
    ['Upload the signature and the head (compare-and-swap on the live ETags)', '5eb8f41a710faf4aaa4b4ca2c4af96cfcb3cf976d372e4bcbf797e067853a4e2'],
  ].map(Object.freeze)),
});
const UPLOAD_PIN_HOW = 'a changed upload job needs its new pin in UPLOAD_JOB or UPLOAD_STEPS, tools/lib/wfrules.mjs, read with the change';
/**
 * C-WF13: the env of every job of publish.yml and resign.yml, exactly; a job not named here has no env. These carry the target and
 * the head from job to job: build's TARGET decides which index build makes (production or test), sign's HEAD_* which head it signs,
 * upload's which head and target it uploads, verify's which index it reads.
 */
const JOB_ENVS = Object.freeze({
  'publish.yml': Object.freeze({
    build: Object.freeze({ TARGET: '${{ inputs.target }}', REPAIR: '${{ inputs.repair }}' }),
    sign: Object.freeze({ HEAD_SHA256: '${{ needs.build.outputs.head_sha256 }}', HEAD_COMMENT: '${{ needs.build.outputs.head_comment }}' }),
    'sign-test': Object.freeze({ HEAD_SHA256: '${{ needs.build.outputs.head_sha256 }}', HEAD_COMMENT: '${{ needs.build.outputs.head_comment }}' }),
    upload: UPLOAD_ENV['publish.yml'],
    verify: Object.freeze({ TARGET: '${{ inputs.target }}' }),
  }),
  'resign.yml': Object.freeze({
    sign: Object.freeze({ HEAD_SHA256: '${{ needs.head.outputs.head_sha256 }}', HEAD_COMMENT: '${{ needs.head.outputs.head_comment }}' }),
    upload: UPLOAD_ENV['resign.yml'],
  }),
});
/** C-WF13: a status function, in any case: in a step's if it overrides the default success(), so the step runs after a failed wait. */
const STATUS_FN_RE = /\b(always|failure|cancelled|success)\s*\(/i;
const isWaitStep = (s) => isMap(s) && s.name === WAIT_STEP_NAME;
/**
 * The job ifs the rules pin (C-WF8, C-WF10, C-WF12). Each is compared with the value as written, which must be exactly
 * `${{ <pin> }}`: GitHub never trims an if, and any text outside its `${{ }}` makes it a string that is always true (see expr).
 */
const PINNED_IFS = Object.freeze({
  'publish.yml': Object.freeze({ sign: "inputs.target == 'production'", 'sign-test': "inputs.target == 'test'", upload: UPLOAD_IF, verify: VERIFY_IF }),
  'resign.yml': Object.freeze({ head: "needs.check.outputs.needed == 'true'" }),
});
const isPinned = (f, id) => Object.hasOwn(PINNED_IFS, f) && Object.hasOwn(PINNED_IFS[f], id);
const pinText = (f, id) => `\${{ ${PINNED_IFS[f][id]} }}`;
/** Job `id` of workflow `f` has an if pinned in PINNED_IFS, written exactly as pinned. */
const hasPinnedIf = (f, id, job) => isPinned(f, id) && isMap(job) && job.if === pinText(f, id);
/** The UTF-8 reader of the workflow files: a byte that is not UTF-8 is refused, never replaced; a byte order mark is kept. */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v) => (isMap(v) ? Object.keys(v) : []);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (a) => [...a].sort();
const listOf = (v) => (typeof v === 'string' ? [v] : Array.isArray(v) ? v : []);
const where = (f, id, k) => `${f} job ${id}${k ? ` step ${k}` : ''}`;
/**
 * The expression GitHub evaluates for an if, with its whitespace collapsed, or null when GitHub reads the value as no one expression.
 * A value without `${{` is an expression as it is. A value with one is an expression only when it is exactly one `${{ ... }}` with
 * nothing before or after it, its end the first `}}` outside single quotes (TemplateReader.ParseScalar in GitHub's runner). Text
 * outside it, even one space or the line break a `|` block ends with, makes GitHub evaluate format('...{0}...', ...), a non-empty
 * string, so the if is always true. The value is never trimmed, since GitHub does not trim it. A value that is not text is returned
 * as it is.
 */
export function expr(v) {
  if (typeof v !== 'string') return v;
  const collapse = (s) => s.replace(/\s+/g, ' ').trim();
  if (!v.includes('${{')) return collapse(v);
  if (!v.startsWith('${{')) return null;
  let quoted = false;
  for (let k = 3; k < v.length; k++) {
    if (v[k] === "'") quoted = !quoted;
    else if (!quoted && v[k] === '}' && v[k - 1] === '}') {
      const e = collapse(v.slice(3, k - 1));
      return k === v.length - 1 && e !== '' ? e : null;
    }
  }
  return null;
}
/**
 * The expressions of a text: each runs from a `${{` to the first `}}` outside single quotes, where GitHub ends it (see expr), so a
 * `}}` in a string literal never hides the rest of the expression. An expression whose quote is never closed runs to the end. The
 * text is a parsed key or value (see texts), never a raw line: a quote in a YAML comment, or the '' a YAML single-quoted value
 * writes for one quote, would move the end of an expression and hide the rest of it.
 */
function exprs(text) {
  const out = [];
  for (let from = text.indexOf('${{'); from !== -1;) {
    let quoted = false;
    let k = from + 3;
    for (; k < text.length; k++) {
      if (text[k] === "'") quoted = !quoted;
      else if (!quoted && text[k] === '}' && text[k + 1] === '}') break;
    }
    out.push(text.slice(from + 3, k));
    from = text.indexOf('${{', k + 2);
  }
  return out;
}
/**
 * Every text of a parsed node, as GitHub reads it: the mapping keys and the scalar values at every level, comments gone and quotes
 * read, but nothing inside a node of `skip`.
 */
function* texts(v, skip = new Set()) {
  if (skip.has(v)) return;
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* texts(x, skip);
  else if (isMap(v)) for (const [k, x] of Object.entries(v)) { yield k; yield* texts(x, skip); }
}
/** The most of an expression a problem line shows: one line per problem stays short, whatever the length of the expression. */
const SHOWN = 200;
const shown = (e) => (e.length > SHOWN ? `${e.slice(0, SHOWN)}...` : e);
/** `v` as canonical JSON: the mapping keys sorted at every level. */
const canon = (v) => (isMap(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`
  : Array.isArray(v) ? `[${v.map(canon).join(',')}]` : JSON.stringify(v ?? null));
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const orList = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} or ${a[a.length - 1]}`);
const isUpload = (s) => isMap(s) && typeof s.uses === 'string' && s.uses.startsWith('actions/upload-artifact@');
const isCheckout = (s) => isMap(s) && typeof s.uses === 'string' && s.uses.startsWith('actions/checkout@');
const stepsOf = (job) => (isMap(job) && Array.isArray(job.steps) ? job.steps : []);
const jobsOf = (w) => (w && isMap(w.doc.jobs) ? w.doc.jobs : Object.create(null));
/** The ifs of a job and of its steps written without `${{`: GitHub reads each such value whole as one expression. */
const bareIfs = (job) => [job, ...stepsOf(job)].map((n) => (isMap(n) ? n.if : undefined)).filter((v) => typeof v === 'string' && !v.includes('${{'));

/** The triggers of a workflow's `on` value, as C-WF1 reads them: a name, a list of names, or the keys of a mapping. */
export function triggersOf(on) {
  if (typeof on === 'string') return [on];
  if (Array.isArray(on)) return on.map(String);
  return keys(on);
}

/** The text of a workflow file, or an error when it is not valid UTF-8 (another reader may decode such a byte another way). */
function readUtf8(file) {
  const bytes = fs.readFileSync(file);
  try {
    return UTF8.decode(bytes);
  } catch {
    throw new Error('not valid UTF-8 (a byte this reader would replace and another reader may decode as a character, a line break among them)');
  }
}

/**
 * Reads every file of <root>/.github/workflows. A file that is not valid UTF-8 or is outside the YAML subset is an error that every
 * rule reports.
 */
export function loadWorkflows(root) {
  const ws = { root, files: [], wf: Object.create(null), errors: [] };
  const dir = path.join(root, '.github', 'workflows');
  let names;
  try { names = fs.readdirSync(dir).sort(); } catch (e) { ws.errors.push(`.github/workflows: ${e.code ?? e.message}`); return ws; }
  for (const f of names) {
    ws.files.push(f);
    try {
      const text = readUtf8(path.join(dir, f));
      const { value, spans, lines } = parseYaml(text);
      ws.wf[f] = { text, doc: value, spans, lines };
    } catch (e) {
      ws.errors.push(`${f}: ${e.message}`);
    }
  }
  return ws;
}

/** The lines (first and last index) of job `id` of a workflow source, or null. */
export function jobLines(src, id) {
  const { value, spans } = parseYaml(src);
  const job = isMap(value.jobs) ? value.jobs[id] : undefined;
  return isMap(job) ? spans.get(job) : null;
}

function spanText(w, node) {
  const s = w.spans.get(node);
  return s ? w.lines.slice(s.start, s.end + 1).join('\n') : '';
}

function* jobsIn(ws, files = Object.keys(ws.wf)) {
  for (const f of files) {
    const w = ws.wf[f];
    if (!w) continue;
    for (const [id, job] of Object.entries(jobsOf(w))) yield { f, w, id, job };
  }
}

function* stepsIn(ws, files) {
  for (const j of jobsIn(ws, files)) for (const [k, step] of stepsOf(j.job).entries()) yield { ...j, k: k + 1, step };
}

function usesOf(ws) {
  const out = [];
  for (const { f, id, job } of jobsIn(ws)) {
    if (isMap(job) && 'uses' in job) out.push({ at: where(f, id), uses: job.uses });
    stepsOf(job).forEach((s, k) => { if (isMap(s) && 'uses' in s) out.push({ at: where(f, id, k + 1), uses: s.uses }); });
  }
  return out;
}

/** C-WF1: exactly the three workflow files, each with exactly its triggers; never pull_request_target, workflow_run, issue_comment. */
function cwf1(ws) {
  const p = [...ws.errors];
  for (const f of ws.files) {
    if (!(f in TRIGGERS)) p.push(`${f}: not one of the workflows ${Object.keys(TRIGGERS).join(', ')} (a new workflow changes this rule first)`);
  }
  for (const [f, want] of Object.entries(TRIGGERS)) {
    const w = ws.wf[f];
    if (!w) { if (!ws.files.includes(f)) p.push(`${f}: missing`); continue; }
    const got = triggersOf(w.doc.on);
    for (const t of got) if (FORBIDDEN_TRIGGERS.includes(t)) p.push(`${f}: trigger ${t} is forbidden`);
    if (!same(sorted(got), sorted(want))) p.push(`${f}: triggers ${got.join(', ') || 'none'}, expected exactly ${want.join(', ')}`);
  }
  for (const [f, w] of Object.entries(ws.wf)) {
    // A comment starts at a # at the start of a line or after a space (tabs are refused): a # after U+00A0 is text to YAML.
    const code = w.text.replace(/(^| )#.*$/gm, '$1');
    for (const t of FORBIDDEN_TRIGGERS) if (new RegExp(`(^|[^A-Za-z0-9_-])${t}($|[^A-Za-z0-9_-])`, 'm').test(code)) p.push(`${f}: names ${t}`);
  }
  return [...new Set(p)];
}

/**
 * C-WF2: every `uses:` names a commit by its full 40-hex SHA, written `owner/repo@<sha> # vX.Y.Z` (the release tag the SHA was read
 * from, docs/RUNBOOK.md "Pinned actions"), and every use of one action names the same commit and tag. Nothing else is a pin: a tag,
 * a branch, a short SHA, a local action, a docker image or a placeholder fails.
 */
function cwf2(ws) {
  const p = [...ws.errors];
  const all = usesOf(ws);
  for (const u of all) {
    if (typeof u.uses !== 'string' || !PIN_RE.test(u.uses)) p.push(`${u.at}: uses ${JSON.stringify(u.uses)} is not pinned to a 40-hex commit SHA`);
  }
  let lines = 0;
  const pins = new Map();
  for (const [f, w] of Object.entries(ws.wf)) {
    w.lines.forEach((l, i) => {
      if (!/^ *(?:- +)?uses:/.test(l)) return;
      lines++;
      const m = USES_LINE_RE.exec(l);
      if (!m) { p.push(`${f} line ${i + 1}: a uses: line must be written owner/repo@<40-hex commit> # vX.Y.Z`); return; }
      const pin = `${m[2]} # ${m[3]}`;
      if (!pins.has(m[1])) pins.set(m[1], new Map());
      if (!pins.get(m[1]).has(pin)) pins.get(m[1]).set(pin, `${f} line ${i + 1}`);
    });
  }
  for (const [action, seen] of pins) {
    if (seen.size > 1) p.push(`${action} is pinned ${seen.size} ways (one action, one commit and tag): ${[...seen].map(([pin, at]) => `${pin} at ${at}`).join('; ')}`);
  }
  if (lines !== all.length) p.push(`the files hold ${lines} uses: lines, the workflow structure ${all.length}`);
  return p;
}

/** C-WF3: no expression inside any `run:` (values reach scripts through env and arguments), no shell or defaults override. */
function cwf3(ws) {
  const p = [...ws.errors];
  for (const [f, w] of Object.entries(ws.wf)) if ('defaults' in w.doc) p.push(`${f}: defaults (a run override)`);
  for (const { f, id, job } of jobsIn(ws)) if (isMap(job) && 'defaults' in job) p.push(`${where(f, id)}: defaults (a run override)`);
  for (const { f, id, k, step } of stepsIn(ws)) {
    if (!isMap(step)) continue;
    if ('shell' in step) p.push(`${where(f, id, k)}: shell (the runner's default bash only)`);
    if (!('run' in step)) continue;
    if (typeof step.run !== 'string') p.push(`${where(f, id, k)}: run is not text`);
    else if (step.run.includes('${{')) p.push(`${where(f, id, k)}: run holds an expression; pass the value through env`);
  }
  return p;
}

/** C-WF4: no workflow sets the head lifetime (D36: the tools write 60 days). */
function cwf4(ws) {
  const p = [...ws.errors];
  for (const [f, w] of Object.entries(ws.wf)) if (/lifetime-days/.test(w.text)) p.push(`${f}: names --lifetime-days`);
  return p;
}

/**
 * C-WF5: MINISIGN_ secrets only in jobs with environment index, R2_ secrets and variables only with environment mirror, no other
 * secret or variable, no read of a whole context (toJSON(secrets), vars.*, an index), no secrets: inherit, nothing outside the jobs,
 * each read found in any case, in every ${{ }} of every parsed key and value (texts, never the raw lines) and in every if written
 * without one (VALUE_CONTEXTS), a read of a whole context named once per expression, cut to SHOWN characters; index only on sign,
 * mirror only on upload; permissions contents: read everywhere, actions: read only on publish.yml's build and on the upload of both
 * signing workflows, where it is required (their wait step reads the run's jobs), nothing writes. In publish.yml and resign.yml a
 * secret or variable is read only in a step's env, never in a job's env or anywhere else of a job, and never in the wait step
 * (C-WF13), which runs before the signature is known.
 * Every job runs on runs-on: ubuntu-24.04 itself: no container, no services, no self-hosted runner or label list; no env at
 * workflow level (it would reach every job, the sign jobs included).
 */
function cwf5(ws) {
  const p = [...ws.errors];
  for (const [f, w] of Object.entries(ws.wf)) {
    if ('env' in w.doc) p.push(`${f}: env at workflow level (it reaches every job, the sign jobs included; set env on a job or a step)`);
    // GitHub reads function and context names in any case: toJson(Secrets) and FROMJSON(vars) are toJSON(secrets) and fromJSON(vars).
    for (const m of w.text.matchAll(/\b(to|from)JSON\s*\(\s*(secrets|vars)\s*\)/gi)) p.push(`${f}: ${m[1].toLowerCase()}JSON(${m[2].toLowerCase()})`);
    if (/^\s*secrets\s*:\s*inherit\b/m.test(w.text)) p.push(`${f}: secrets: inherit`);
    for (const m of w.text.matchAll(/\b(secrets|vars)\s*\[/gi)) p.push(`${f}: ${m[1].toLowerCase()}[...] (only ${m[1].toLowerCase()}.<NAME> is read)`);
    const perms = w.doc.permissions;
    if (!isMap(perms) || !same(keys(perms), ['contents']) || perms.contents !== 'read') p.push(`${f}: workflow permissions must be exactly contents: read`);
    const jobs = jobsOf(w);
    const inJobs = new Set(Object.values(jobs).filter(isMap));
    for (const t of texts(w.doc, inJobs)) {
      for (const e of exprs(t)) if (/\b(secrets|vars)\b/i.test(e)) p.push(`${f}: a secret or variable outside the jobs: \${{${shown(e)}}}`);
    }
    for (const [id, job] of Object.entries(jobs)) {
      if (!isMap(job)) { p.push(`${where(f, id)}: not a mapping`); continue; }
      for (const k of ['container', 'services']) if (k in job) p.push(`${where(f, id)}: ${k} (a job runs on GitHub's hosted runner itself, with no image in or beside it)`);
      if (job['runs-on'] !== RUNNER) p.push(`${where(f, id)}: runs-on ${JSON.stringify(job['runs-on'] ?? null)}, expected ${RUNNER} (GitHub's hosted runner only)`);
      const env = job.environment;
      const want = JOB_ENV[f]?.[id];
      if (env !== undefined && typeof env !== 'string') p.push(`${where(f, id)}: environment must be a plain name`);
      else if (env !== want) p.push(`${where(f, id)}: environment ${env ?? 'none'}, expected ${want ?? 'none'}`);
      if ('secrets' in job) p.push(`${where(f, id)}: passes secrets to a reusable workflow`);
      if (SIGNING.includes(f)) {
        // Only a step's env may read one: a job env would reach every step of the job, the wait step and the setup steps included.
        const stepEnvs = new Set(stepsOf(job).filter((s) => isMap(s) && !isWaitStep(s) && isMap(s.env)).map((s) => s.env));
        // Each named read once (a read of a whole context is its own problem below, once per expression).
        const named = (es) => new Set(es.flatMap((e) => VALUE_CONTEXTS.flatMap(({ kind, re }) => [...e.matchAll(re)].filter((m) => m[1] !== undefined).map((m) => `${kind} ${m[1]}`))));
        for (const r of named([...[...texts(job, stepEnvs)].flatMap(exprs), ...bareIfs(job)])) p.push(`${where(f, id)}: ${r} outside a step's env`);
        stepsOf(job).forEach((s, k) => {
          if (isWaitStep(s)) for (const r of named([...texts(s)].flatMap(exprs))) p.push(`${where(f, id, k + 1)}: ${r} in the wait step (it runs before the signature is known)`);
        });
      }
      for (const e of [...[...texts(job)].flatMap(exprs), ...bareIfs(job)]) {
        for (const { ctx, table, kind, re } of VALUE_CONTEXTS) {
          let whole = false;
          for (const m of e.matchAll(re)) {
            const n = m[1];
            if (n === undefined) whole = true;
            else if (!Object.hasOwn(table, n)) p.push(`${where(f, id)}: ${kind} ${n} is not one this repository names`);
            else if (table[n] !== env) p.push(`${where(f, id)}: ${kind} ${n} belongs only in a job with environment ${table[n]}`);
          }
          // One problem per expression and context, not per read: each would hold the expression.
          if (whole) p.push(`${where(f, id)}: the whole ${ctx} context in \${{${shown(e)}}} (only ${ctx}.<NAME> is read; not ${ctx}.*, an index or a spaced dot)`);
        }
      }
      const jp = job.permissions;
      const actionsOk = (ACTIONS_READ[f] ?? []).includes(id);
      const good = isMap(jp) && jp.contents === 'read' && keys(jp).every((k) => k === 'contents' || (k === 'actions' && actionsOk && jp.actions === 'read'));
      if (!good) p.push(`${where(f, id)}: permissions must be contents: read${actionsOk ? ' (actions: read allowed)' : ''} only, got ${JSON.stringify(jp ?? null)}`);
      if (SIGNING.includes(f) && id === 'upload' && !(isMap(jp) && jp.actions === 'read')) p.push(`${where(f, id)}: permissions must be contents: read and actions: read (its wait step reads the run's jobs), got ${JSON.stringify(jp ?? null)}`);
    }
    for (const [id, e] of Object.entries(JOB_ENV[f] ?? {})) if (!isMap(jobs[id])) p.push(`${where(f, id)}: missing (the only job with environment ${e})`);
  }
  return [...new Set(p)];
}

/** C-WF6: publish.yml and resign.yml share the workflow-level group index-sign, never cancelled, queued; nothing else uses it. */
function cwf6(ws) {
  const p = [...ws.errors];
  for (const f of SIGNING) {
    const w = ws.wf[f];
    if (!w) { p.push(`${f}: missing`); continue; }
    const c = w.doc.concurrency;
    const ok = isMap(c) && same(sorted(keys(c)), ['cancel-in-progress', 'group', 'queue']) && c.group === 'index-sign'
      && c['cancel-in-progress'] === 'false' && c.queue === 'max';
    if (!ok) p.push(`${f}: concurrency must be exactly { group: index-sign, cancel-in-progress: false, queue: max }, got ${JSON.stringify(c ?? null)}`);
  }
  for (const { f, id, job } of jobsIn(ws)) if (isMap(job) && 'concurrency' in job) p.push(`${where(f, id)}: concurrency at job level`);
  for (const [f, w] of Object.entries(ws.wf)) if (!SIGNING.includes(f) && /index-sign/.test(w.text)) p.push(`${f}: names the group index-sign`);
  return p;
}

/**
 * C-WF7: the sign jobs of publish.yml and resign.yml have byte-identical steps and the same job-level env keys (HEAD_SHA256,
 * HEAD_COMMENT); they differ only in the needs job and the outputs source of that env (and publish.yml's target if, C-WF8). They
 * check out only the public keys folder and run no npm, Node or AWS CLI. Their steps are exactly SIGN_STEPS: each step's name and
 * the SHA-256 of the whole step. Head, signature and catalog artifacts are kept 90 days.
 */
function cwf7(ws) {
  const p = [...ws.errors];
  const sign = {};
  for (const f of SIGNING) {
    const job = jobsOf(ws.wf[f]).sign;
    if (!isMap(job)) { p.push(`${f}: no sign job`); continue; }
    sign[f] = job;
    const n = SIGN_NEEDS[f];
    for (const k of keys(job)) if (!SIGN_KEYS.includes(k)) p.push(`${where(f, 'sign')}: key ${k} (allowed: ${SIGN_KEYS.join(', ')})`);
    if (!same(listOf(job.needs), [n])) p.push(`${where(f, 'sign')}: needs must be ${n}`);
    const wantEnv = { HEAD_SHA256: `\${{ needs.${n}.outputs.head_sha256 }}`, HEAD_COMMENT: `\${{ needs.${n}.outputs.head_comment }}` };
    const env = job.env;
    if (!isMap(env) || !same(sorted(keys(env)), sorted(keys(wantEnv))) || Object.entries(wantEnv).some(([k, v]) => env[k] !== v)) {
      p.push(`${where(f, 'sign')}: env must be exactly ${JSON.stringify(wantEnv)}`);
    }
    if (f === 'resign.yml' && 'if' in job) p.push(`${where(f, 'sign')}: if (it runs whenever head succeeded)`);
    const steps = stepsOf(job);
    if (steps.length === 0) p.push(`${where(f, 'sign')}: no steps`);
    if (steps.length !== SIGN_STEPS.length) p.push(`${where(f, 'sign')}: ${steps.length} steps, the pinned list has ${SIGN_STEPS.length} (${PIN_HOW})`);
    for (let k = 0; k < Math.min(steps.length, SIGN_STEPS.length); k++) {
      const [name, sum] = SIGN_STEPS[k];
      const got = { name: isMap(steps[k]) ? steps[k].name ?? null : null, sum: sha256(canon(steps[k])) };
      if (got.name !== name || got.sum !== sum) {
        p.push(`${where(f, 'sign', k + 1)}: ${JSON.stringify(got.name)} sha256 ${got.sum}, pinned ${JSON.stringify(name)} sha256 ${sum} (${PIN_HOW})`);
        break;
      }
    }
    const wantWith = { ref: SHA_EXPR, 'persist-credentials': 'false', 'sparse-checkout': KEYS_DIR, 'sparse-checkout-cone-mode': 'false' };
    const co = steps.filter(isCheckout);
    if (co.length !== 1 || !isMap(co[0].with) || !same(sorted(Object.entries(co[0].with)), sorted(Object.entries(wantWith)))) {
      p.push(`${where(f, 'sign')}: exactly one checkout, of ${KEYS_DIR} only, with ${JSON.stringify(wantWith)}`);
    }
    steps.forEach((s, k) => {
      if (!isMap(s)) return;
      if (typeof s.uses === 'string' && !/^actions\/(checkout|download-artifact|upload-artifact)@/.test(s.uses)) {
        p.push(`${where(f, 'sign', k + 1)}: uses ${s.uses} (only checkout, download-artifact and upload-artifact)`);
      }
      const m = typeof s.run === 'string' ? NO_CODE_RE.exec(s.run) : null;
      if (m) p.push(`${where(f, 'sign', k + 1)}: runs ${m[1]}`);
    });
    const ups = steps.filter(isUpload);
    if (ups.length !== 1 || !isMap(ups[0].with) || ups[0].with.name !== 'signature') p.push(`${where(f, 'sign')}: uploads exactly one artifact, signature`);
  }
  const [a, b] = [sign['publish.yml'], sign['resign.yml']];
  if (a && b) {
    const ta = spanText(ws.wf['publish.yml'], a.steps).split('\n');
    const tb = spanText(ws.wf['resign.yml'], b.steps).split('\n');
    if (ta.join('\n') === '' || ta.join('\n') !== tb.join('\n')) {
      let k = 0;
      while (k < ta.length && ta[k] === tb[k]) k++;
      p.push(`the sign jobs' steps differ (they must be byte-identical): first at line ${k + 1} of the steps, ${JSON.stringify(ta[k] ?? '')} and ${JSON.stringify(tb[k] ?? '')}`);
    }
    for (const k of new Set([...keys(a), ...keys(b)])) {
      if (!['needs', 'env', 'if', 'steps'].includes(k) && !same(a[k], b[k])) p.push(`the sign jobs differ in ${k}`);
    }
  }
  for (const { f, id, k, step } of stepsIn(ws, SIGNING)) {
    if (!isUpload(step)) continue;
    const name = isMap(step.with) ? step.with.name : undefined;
    const days = ARTIFACT_DAYS[name];
    if (days === undefined) p.push(`${where(f, id, k)}: artifact ${name} is not one of ${Object.keys(ARTIFACT_DAYS).join(', ')}`);
    else if (step.with['retention-days'] !== days) p.push(`${where(f, id, k)}: artifact ${name} must carry retention-days ${days}`);
  }
  return [...new Set(p)];
}

/**
 * C-WF8 (publish.yml): no job that runs for target test names index; sign, sign-test and upload have the ifs PINNED_IFS pins,
 * written exactly, and upload needs build only (sign's own needs), so GitHub asks for the index and mirror approvals at once.
 */
function cwf8(ws) {
  const f = 'publish.yml';
  const w = ws.wf[f];
  if (!w) return [...ws.errors, `${f}: missing`];
  const p = [...ws.errors];
  const jobs = jobsOf(w);
  const want = ['build', 'sign', 'sign-test', 'upload', 'verify'];
  if (!same(sorted(keys(jobs)), want)) p.push(`${f}: jobs ${keys(jobs).join(', ')}, expected exactly ${want.join(', ')}`);
  const wd = isMap(w.doc.on) ? w.doc.on.workflow_dispatch : undefined;
  const target = isMap(wd) && isMap(wd.inputs) ? wd.inputs.target : undefined;
  if (!isMap(target) || target.type !== 'choice' || !same(sorted(listOf(target.options)), ['production', 'test'])) {
    p.push(`${f}: input target must be a choice of exactly production and test`);
  }
  for (const [id, job] of Object.entries(jobs)) if (isMap(job) && job.environment === 'index' && id !== 'sign') p.push(`${where(f, id)}: names environment index (only sign may)`);
  if (!hasPinnedIf(f, 'sign', jobs.sign)) p.push(`${where(f, 'sign')}: if must be exactly ${pinText(f, 'sign')}`);
  const st = jobs['sign-test'];
  if (!isMap(st) || 'environment' in st || !hasPinnedIf(f, 'sign-test', st)) p.push(`${where(f, 'sign-test')}: must have no environment and if exactly ${pinText(f, 'sign-test')}`);
  const up = jobs.upload;
  if (!isMap(up) || !same(listOf(up.needs), ['build'])) p.push(`${where(f, 'upload')}: needs must be exactly [build]`);
  if (!hasPinnedIf(f, 'upload', up)) p.push(`${where(f, 'upload')}: if must be exactly ${pinText(f, 'upload')}`);
  return p;
}

/** C-WF9 (publish.yml, resign.yml): no sha input, every checkout at github.sha, every job starts with the run-attempt guard. */
function cwf9(ws) {
  const p = [...ws.errors];
  const INPUTS = { 'publish.yml': ['lift', 'repair', 'target'], 'resign.yml': [] };
  for (const f of SIGNING) {
    const w = ws.wf[f];
    if (!w) { p.push(`${f}: missing`); continue; }
    const wd = isMap(w.doc.on) ? w.doc.on.workflow_dispatch : undefined;
    const inputs = isMap(wd) && isMap(wd.inputs) ? keys(wd.inputs) : [];
    if (inputs.includes('sha')) p.push(`${f}: input sha (the run's only commit is github.sha)`);
    if (!same(sorted(inputs), INPUTS[f])) p.push(`${f}: inputs ${inputs.join(', ') || 'none'}, expected ${INPUTS[f].join(', ') || 'none'}`);
    if (/continue-on-error/.test(w.text)) p.push(`${f}: continue-on-error`);
    const jobs = jobsOf(w);
    for (const [id, job] of Object.entries(jobs)) {
      const steps = stepsOf(job);
      if (!same(steps[0], { ...GUARD_STEP })) p.push(`${where(f, id)}: the first step must be the run-attempt guard (${GUARD_STEP.name})`);
      steps.forEach((s, k) => {
        if (isCheckout(s) && (!isMap(s.with) || s.with.ref !== SHA_EXPR)) p.push(`${where(f, id, k + 1)}: checkout must have ref: ${SHA_EXPR}`);
      });
    }
    const builder = f === 'publish.yml' ? 'build' : 'head';
    if (!same(stepsOf(jobs[builder])[1], { ...MAIN_HEAD_STEP })) p.push(`${where(f, builder)}: the second step must be the head-of-main check (${MAIN_HEAD_STEP.name})`);
  }
  return p;
}

/**
 * C-WF10 (resign.yml): upload needs exactly [head] (sign's own needs, so the index and mirror approvals are asked at once) with
 * GitHub's default if; its wait step (C-WF13) holds it until sign succeeded. head runs only when check says needed.
 */
function cwf10(ws) {
  const f = 'resign.yml';
  const w = ws.wf[f];
  if (!w) return [...ws.errors, `${f}: missing`];
  const p = [...ws.errors];
  const jobs = jobsOf(w);
  const want = ['check', 'head', 'sign', 'upload', 'verify'];
  if (!same(sorted(keys(jobs)), want)) p.push(`${f}: jobs ${keys(jobs).join(', ')}, expected exactly ${want.join(', ')}`);
  const up = jobs.upload;
  if (!isMap(up) || !same(listOf(up.needs), ['head'])) p.push(`${where(f, 'upload')}: needs must be exactly [head]`);
  if (isMap(up) && 'if' in up) p.push(`${where(f, 'upload')}: if (GitHub's default runs it only when head succeeded)`);
  const head = jobs.head;
  if (!isMap(head) || !same(listOf(head.needs), ['check'])) p.push(`${where(f, 'head')}: needs must be check`);
  if (!hasPinnedIf(f, 'head', head)) p.push(`${where(f, 'head')}: if must be exactly ${pinText(f, 'head')}`);
  const on = w.doc.on;
  const sched = isMap(on) ? on.schedule : undefined;
  if (!Array.isArray(sched) || sched.length !== 1 || !isMap(sched[0]) || !same(keys(sched[0]), ['cron']) || sched[0].cron !== '17 6 * * 1') {
    p.push(`${f}: schedule must be exactly cron '17 6 * * 1'`);
  }
  const wd = isMap(on) ? on.workflow_dispatch : undefined;
  if (!(wd === null || (isMap(wd) && keys(wd).length === 0))) p.push(`${f}: workflow_dispatch takes no inputs`);
  return p;
}

/**
 * The files whose names match `re`, with their paths relative to the root: under the folder `rel` and its subfolders (tools/test
 * and node_modules aside), or with `rel` '' the files at the root only.
 */
function filesUnder(root, rel, re) {
  const out = [];
  const walk = (r) => {
    let ents;
    try { ents = fs.readdirSync(path.join(root, r), { withFileTypes: true }); } catch { return; }
    for (const e of ents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const q = r ? `${r}/${e.name}` : e.name;
      if (e.isDirectory()) { if (r && q !== 'tools/test' && e.name !== 'node_modules') walk(q); continue; }
      if (e.isFile() && re.test(e.name)) out.push({ rel: q, text: fs.readFileSync(path.join(root, q), 'utf8') });
    }
  };
  walk(rel);
  return out;
}

const RULE_FILE = 'tools/lib/wfrules.mjs';
const READER = 'tools/lib/reviewer.mjs';
/** A name that stores a reviewer: a reviewer file, or a reviewer id or login key. */
const REVIEWER_KEY_RE = /reviewer[^/\s]*\.json|reviewer[_-]?(?:id|login)\b/i;
const ARG_OR_ENV_RES = [/--reviewer/i, /REVIEWER/, /(?:process\.env|\benv)\s*(?:\?\.|\.|\[\s*['"`])\s*[A-Za-z0-9_]*reviewer/i];
/** A login in code: a `.login`, or an Actions actor. */
const WHO_RE = String.raw`(?:[\w$.?]*\.login\b|\b(?:github\.)?(?:actor|triggering_actor)\b)`;
/** A quoted literal that is not one of typeof's answers. */
const QUOTED_RE = String.raw`["'](?!(?:string|number|object|undefined|boolean|function|bigint|symbol)["'])[^"'\n]+["']`;
/** Any quoted literal. */
const ANY_QUOTED_RE = String.raw`["'][^"'\n]+["']`;
const whoLiteral = (quoted) => new RegExp(String.raw`${WHO_RE}\s*[!=]==?\s*${quoted}|${quoted}\s*[!=]==?\s*${WHO_RE}`);
const ID_LITERAL_RES = [
  /\b(?:user|actor|owner|approver|reviewer|login)[_-]?id["']?\s*(?:[:=]|[!=]==?)\s*["']?[0-9]+/i,
  /\.id\s*[!=]==?\s*["']?[0-9]+|["']?[0-9]+["']?\s*[!=]==?\s*[A-Za-z_$][\w$.?]*\.id\b/,
];
/**
 * A user id or login written as a literal: a name for a user's, actor's, owner's, approver's or reviewer's id or login given or
 * compared with a literal, a `.id` or a `.login` (or an Actions actor) compared with one, either way round.
 */
const LITERAL_USER_RES = [...ID_LITERAL_RES, whoLiteral(QUOTED_RE)];
/**
 * LITERAL_USER_RES for a workflow line, which is matched in lower case (GitHub reads context and property names in any case). A
 * workflow expression has no typeof, so no literal is let through as one of its answers: in lower case 'String' would be one.
 */
const WF_LITERAL_USER_RES = [...ID_LITERAL_RES, whoLiteral(ANY_QUOTED_RE)];
/**
 * A YAML line without its comment: a `#` at the start or after a space (U+0020; tabs are refused). A `#` after U+00A0 or another
 * Unicode space is text to YAML, never a comment. A ` #` inside a quoted value is text too, which only the parsed reading sees
 * (entryTexts).
 */
const uncommented = (line) => line.replace(/(^| )#.*$/, '');
/**
 * The texts of a parsed workflow for C-WF11, as GitHub reads them (see texts): every mapping key and scalar value at every level,
 * a key with a scalar value as one text `key: value`, so a literal given to a user id key is found however the value is written
 * (plain, quoted or a block). A key is a plain word (yamlsub.mjs), so the line reading sees each one whole as well.
 */
function* entryTexts(v) {
  if (typeof v === 'string') yield v;
  else if (Array.isArray(v)) for (const x of v) yield* entryTexts(x);
  else if (isMap(v)) {
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string') yield `${k}: ${x}`;
      else { yield k; yield* entryTexts(x); }
    }
  }
}
/** A reviewer in a parsed text, with at most 80 characters of its line either side, so a problem line stays short. */
const REVIEWER_IN_RE = /[^\n]{0,80}reviewer[^\n]{0,80}/i;

/**
 * C-WF11 (plan 4.1, 4.2): no reviewer is written in the repository; the tools read it at run time from the environments'
 * protection rules (tools/lib/reviewer.mjs). No workflow names a reviewer outside a comment (no input, variable or secret); no
 * workflow or tool writes a user id or login as a literal. A workflow is read line by line without its YAML comments and also as
 * GitHub reads it (entryTexts: a quoted ` #` is text, a block value runs over lines, which `\s*` spans, and a shell comment in a
 * run block is text too), a literal matched in lower case both ways, so the direct forms (see the RUNBOOK residual on C-WF11) are read whatever the YAML quoting, comments or block layout. No tool
 * takes a reviewer argument or environment variable; there is no
 * reviewer file, and no tool, workflow or document names one or a reviewer id or login key; tools/lib/reviewer.mjs exists, imports
 * only ./github.mjs and reads neither process nor a module loaded at run time. A static rule cannot know the real login and id:
 * tools/check-envs.mjs looks for them in every path, file and commit at the run's commit (C-ENV1).
 */
function cwf11(ws) {
  const p = [...ws.errors];
  for (const f of ws.files) {
    const w = ws.wf[f];
    if (!w) continue;
    w.text.split('\n').forEach((l, i) => {
      const code = uncommented(l);
      if (/reviewer/i.test(code)) p.push(`${f}: names a reviewer outside a comment (line ${i + 1})`);
      // GitHub reads context and property names in any case (GitHub.Actor, sender.ID), so a workflow line is matched in lower case.
      if (WF_LITERAL_USER_RES.some((re) => re.test(code.toLowerCase()))) p.push(`${f}: a user id or login written as a literal (line ${i + 1})`);
    });
    // The parsed texts too: a ` #` inside a quoted value cuts the line above but is text to YAML and GitHub, and a block value splits a
    // comparison over lines. A parsed text has no line number, so the match is shown: a reviewer with at most 80 characters either
    // side (REVIEWER_IN_RE), a literal cut to SHOWN characters.
    for (const t of entryTexts(w.doc)) {
      const name = REVIEWER_IN_RE.exec(t);
      if (name) p.push(`${f}: names a reviewer outside a comment: ${JSON.stringify(name[0])}`);
      const lower = t.toLowerCase();
      const lit = WF_LITERAL_USER_RES.map((re) => re.exec(lower)).find(Boolean);
      if (lit) p.push(`${f}: a user id or login written as a literal: ${JSON.stringify(shown(lit[0]))}`);
    }
    if (REVIEWER_KEY_RE.test(w.text)) p.push(`${f}: names a reviewer file or a reviewer id or login key`);
  }
  const tools = filesUnder(ws.root, 'tools', /\.(?:mjs|cjs|js|json|sh)$/);
  for (const { rel, text } of tools) {
    if (/(^|\/)reviewer[^/]*\.json$/i.test(rel)) { p.push(`${rel}: a reviewer file (the reviewer is read from the environments, never committed)`); continue; }
    if (rel === RULE_FILE) continue;
    if (REVIEWER_KEY_RE.test(text)) p.push(`${rel}: names a reviewer file or a reviewer id or login key`);
    if (ARG_OR_ENV_RES.some((re) => re.test(text))) p.push(`${rel}: a reviewer argument or environment variable`);
    if (LITERAL_USER_RES.some((re) => re.test(text))) p.push(`${rel}: a user id or login written as a literal`);
  }
  const docs = [...filesUnder(ws.root, '', /\.(?:md|json)$/), ...filesUnder(ws.root, 'docs', /\.md$/)];
  for (const { rel, text } of docs) if (REVIEWER_KEY_RE.test(text)) p.push(`${rel}: names a reviewer file or a reviewer id or login key`);
  const reader = tools.find((t) => t.rel === READER);
  if (!reader) return [...p, `${READER}: missing`];
  for (const m of reader.text.matchAll(/^\s*import\b[^'"]*['"]([^'"]+)['"]/gm)) if (m[1] !== './github.mjs') p.push(`${READER}: imports ${m[1]} (it reads the reviewer from API data only)`);
  if (/\bprocess\b/.test(reader.text)) p.push(`${READER}: reads process (no environment, argument or working folder)`);
  if (/\bimport\s*\(|\brequire\s*\(/.test(reader.text)) p.push(`${READER}: loads a module at run time`);
  return p;
}

/** The top-level && terms of an expression (outside parentheses and quotes), or null with an || at the top level or bad nesting. */
function andTerms(e) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let k = 0; k < e.length; k++) {
    const c = e[k];
    if (c === "'") {
      for (k++; k < e.length && !(e[k] === "'" && e[k + 1] !== "'"); k += e[k] === "'" ? 2 : 1);
      if (k >= e.length) return null;
    } else if (c === '(') depth++;
    else if (c === ')') { if (--depth < 0) return null; }
    else if (depth === 0 && e.startsWith('||', k)) return null;
    else if (depth === 0 && e.startsWith('&&', k)) { out.push(e.slice(from, k).trim()); from = k + 2; k++; }
  }
  if (depth !== 0) return null;
  out.push(e.slice(from).trim());
  return out;
}

/**
 * C-WF12: GitHub gives a job without an if the default success(), which is false when any job before it in the needs chain was
 * skipped, not only the ones it names (publish run 44491400412: sign-test signed, sign was skipped, upload ran on its own if and
 * verify was skipped, a green run with no read-back). So a job after a job with an if keeps the default only when that job is a run
 * gate (RUN_GATES); otherwise its own if is one expression (expr: text outside its `${{ }}` makes it always true), has !cancelled()
 * as a top-level && term, calls no always(), success() or failure() in any case (GitHub reads function names in any case), and has
 * needs.<job>.result == 'success' as a top-level && term for each job it names, so nothing around it (an ||, a second comparison)
 * can make it true without that job's success. Every if is read term by term, pinned or not. Every needs names a job of the file.
 * publish.yml verify: needs exactly [upload] and if exactly `${{ VERIFY_IF }}`.
 */
function cwf12(ws) {
  const p = [...ws.errors];
  for (const [f, w] of Object.entries(ws.wf)) {
    const jobs = jobsOf(w);
    const needsOf = (id) => listOf(isMap(jobs[id]) ? jobs[id].needs : undefined);
    for (const [id, job] of Object.entries(jobs)) {
      if (!isMap(job)) continue;
      for (const n of needsOf(id)) if (!isMap(jobs[n])) p.push(`${where(f, id)}: needs ${n}, not a job of ${f}`);
      const before = new Set();
      for (const todo = [...needsOf(id)]; todo.length > 0;) {
        const n = todo.pop();
        if (before.has(n) || !isMap(jobs[n])) continue;
        before.add(n);
        todo.push(...needsOf(n));
      }
      const skippable = [...before].filter((n) => 'if' in jobs[n] && !(RUN_GATES[f] ?? []).includes(n)).sort();
      if (skippable.length === 0) continue;
      if (!('if' in job)) {
        p.push(`${where(f, id)}: no if, so GitHub skips it whenever ${orList(skippable)} is skipped (give it if: \${{ !cancelled() && needs.<job>.result == 'success' }} for each job it needs)`);
        continue;
      }
      const e = expr(job.if);
      if (e === null) p.push(`${where(f, id)}: if is not one expression: GitHub reads text outside its \${{ }} as a string, always true (got ${JSON.stringify(job.if)})`);
      const terms = typeof e === 'string' ? andTerms(e) : null;
      if (!terms || !terms.includes('!cancelled()')) p.push(`${where(f, id)}: if must have !cancelled() as a top-level && term (got ${JSON.stringify(e)})`);
      const status = typeof e === 'string' ? /\b(always|success|failure)\s*\(/i.exec(e) : null;
      if (status) p.push(`${where(f, id)}: if calls ${status[1]}() (only !cancelled() decides on the jobs before it)`);
      for (const n of needsOf(id)) {
        if (!terms || !terms.includes(`needs.${n}.result == 'success'`)) p.push(`${where(f, id)}: if does not require needs.${n}.result == 'success' as a top-level && term`);
      }
    }
  }
  const pw = ws.wf['publish.yml'];
  if (!pw) return [...p, 'publish.yml: missing'];
  const v = jobsOf(pw).verify;
  if (!isMap(v) || !same(listOf(v.needs), ['upload']) || !hasPinnedIf('publish.yml', 'verify', v)) p.push(`publish.yml job verify: needs must be exactly [upload] and if exactly ${pinText('publish.yml', 'verify')}`);
  return [...new Set(p)];
}

/** Every env of a workflow that would set a name in a step's environment: the workflow's, each job's and each step's, with its place. */
function* envsOf(f, w) {
  if (isMap(w.doc.env)) yield [f, w.doc.env];
  for (const [id, job] of Object.entries(jobsOf(w))) {
    if (!isMap(job)) continue;
    if (isMap(job.env)) yield [where(f, id), job.env];
    for (const [k, s] of stepsOf(job).entries()) if (isMap(s) && isMap(s.env)) yield [where(f, id, k + 1), s.env];
  }
}

/**
 * C-WF13 (publish.yml, resign.yml; option F, one approval each of index and mirror, asked at the same time): upload needs only
 * sign's own needs, so it no longer waits for sign, and its own wait step holds it until the run's sign job succeeded.
 * - No job has a job-level name: wait-sign finds sign by its job id, which GitHub shows as the job's name only without one.
 * - No env sets GITHUB_RUN_ID (workflow, job or step), so the run the wait reads is GitHub's own.
 * - The workflow has only the keys SIGNING_TOP_KEYS (no env or defaults, in any spelling), so nothing reaches upload from above.
 * - upload: only the keys UPLOAD_JOB_KEYS (no defaults, shell, working-directory or continue-on-error), needs exactly
 *   [<sign's needs>], permissions contents: read and actions: read, env exactly UPLOAD_ENV (TARGET exactly UPLOAD_TARGET; no
 *   BASH_ENV, NODE_OPTIONS or other key), the timeouts TIMEOUTS of sign and upload.
 * - upload's steps: each has only the keys STEP_KEYS (so no `If:` GitHub might read and the rules would not); the run-attempt
 *   guard, then the checkout and Set up Node exactly UPLOAD_CHECKOUT and UPLOAD_NODE (keys name, uses, with; with exactly as
 *   pinned, so no repository or mirror), then the wait step,
 *   exactly { name, env: WAIT_ENV, run: WAIT_RUN }: no if, no continue-on-error, nothing else; it is there once. No later step has
 *   continue-on-error or an if that calls a status function (STATUS_FN_RE), so nothing of upload runs after a failed wait.
 * - Every `uses` of an upload step is one of UPLOAD_ACTIONS, the whole string with its sha: no other action, no other spelling of
 *   owner/repo (GitHub reads it case-insensitively, C-WF2 keys pins by the string), no local `./` action, no `docker://` image.
 *   Each action's pre: hook (or image build) runs at job start and each post: of steps 1-3 runs after a failed wait, so only these
 *   pinned actions run around the wait. Job-level uses (a reusable workflow), container, services and strategy are kept out by
 *   UPLOAD_JOB_KEYS.
 * - The whole upload job, as C-WF7 pins sign: everything but its steps exactly UPLOAD_JOB, and its steps exactly UPLOAD_STEPS
 *   (each step's name and SHA-256, in order). So every run line, flag (upload.mjs's --target, --key, --prefix, ...), env, with
 *   and if of upload is the one read here; the field checks above give the clearer message for the changes they see.
 * - Every job's env exactly JOB_ENVS, none for a job not named there: build's TARGET and REPAIR, sign's and sign-test's HEAD_*,
 *   upload's, verify's TARGET. A step-level env override (a production TARGET on one step of a run dispatched for test) passes
 *   these rules; upload.mjs's prefix check refuses it at run time.
 * Not covered: the code the steps run and the files it reads, which are the repository's content at github.sha and not read by
 * these rules: tools/publish/wait-sign.mjs, upload.mjs, tools/vendor-host.mjs, the tools/lib files they import, package-lock.json
 * for npm ci, and any file the pinned actions read (package.json for setup-node, for example). Not pinned either: the steps of
 * build (they make the head, the catalog, the archive list and build's outputs head_sha256 and head_comment, so the bytes sign is
 * asked to approve), of sign-test (the test signature and test-key artifacts), of resign.yml's check and head, and of verify;
 * and the job heads other than upload's beyond what C-WF5, C-WF7, C-WF8, C-WF10, C-WF12 and this rule check. That code and those
 * steps decide what is built, signed and uploaded; review of each change to them is what guards them.
 */
function cwf13(ws) {
  const p = [...ws.errors];
  for (const f of SIGNING) {
    const w = ws.wf[f];
    if (!w) { p.push(`${f}: missing`); continue; }
    const jobs = jobsOf(w);
    for (const [id, job] of Object.entries(jobs)) if (isMap(job) && 'name' in job) p.push(`${where(f, id)}: a job-level name (wait-sign finds sign by its job id; a name would let another job be shown as sign)`);
    for (const [at, env] of envsOf(f, w)) for (const k of keys(env)) if (k.toUpperCase() === 'GITHUB_RUN_ID') p.push(`${at}: env sets GITHUB_RUN_ID (the wait reads GitHub's own run)`);
    for (const [id, want] of Object.entries(TIMEOUTS[f])) {
      const job = jobs[id];
      if (!isMap(job) || job['timeout-minutes'] !== want) p.push(`${where(f, id)}: timeout-minutes must be ${want}, got ${JSON.stringify(isMap(job) ? job['timeout-minutes'] ?? null : null)}`);
    }
    for (const [id, job] of Object.entries(jobs)) {
      const want = Object.hasOwn(JOB_ENVS[f], id) ? JOB_ENVS[f][id] : undefined;
      const got = isMap(job) ? job.env : undefined;
      if (want === undefined ? got !== undefined : !isMap(got) || canon(got) !== canon(want)) {
        p.push(`${where(f, id)}: env must be exactly ${want === undefined ? 'none' : JSON.stringify(want)} (JOB_ENVS: the target and the head each job builds, signs, uploads or reads)`);
      }
    }
    const up = jobs.upload;
    if (!isMap(up)) { p.push(`${where(f, 'upload')}: missing`); continue; }
    if (!same(listOf(up.needs), [SIGN_NEEDS[f]])) p.push(`${where(f, 'upload')}: needs must be exactly [${SIGN_NEEDS[f]}], sign's own needs (got ${JSON.stringify(up.needs ?? null)})`);
    const jp = up.permissions;
    if (!isMap(jp) || jp.contents !== 'read' || jp.actions !== 'read') p.push(`${where(f, 'upload')}: permissions must be contents: read and actions: read (the wait step reads the run's jobs)`);
    for (const k of keys(w.doc)) if (!SIGNING_TOP_KEYS.includes(k)) p.push(`${f}: key ${k} at workflow level (only ${SIGNING_TOP_KEYS.join(', ')}; an env or defaults would reach upload's wait step)`);
    for (const k of keys(up)) if (!UPLOAD_JOB_KEYS.includes(k)) p.push(`${where(f, 'upload')}: key ${k} (only ${UPLOAD_JOB_KEYS.join(', ')})`);
    const target = isMap(up.env) ? up.env.TARGET : undefined;
    if (target !== UPLOAD_TARGET[f]) p.push(`${where(f, 'upload')}: env TARGET must be exactly ${JSON.stringify(UPLOAD_TARGET[f])}, got ${JSON.stringify(target ?? null)}`);
    if ('continue-on-error' in up) p.push(`${where(f, 'upload')}: continue-on-error`);
    const head = Object.fromEntries(Object.entries(up).filter(([k]) => k !== 'steps'));
    if (canon(head) !== canon(UPLOAD_JOB[f])) p.push(`${where(f, 'upload')}: must be exactly ${canon(UPLOAD_JOB[f])} apart from its steps (${UPLOAD_PIN_HOW})`);
    const steps = stepsOf(up);
    const pins = UPLOAD_STEPS[f];
    if (!Array.isArray(up.steps) || steps.length !== pins.length) {
      p.push(`${where(f, 'upload')}: ${steps.length} steps, the pinned list has ${pins.length} (${UPLOAD_PIN_HOW})`);
    } else {
      for (const [k, [name, sum]] of pins.entries()) {
        const got = { name: isMap(steps[k]) ? steps[k].name ?? null : null, sum: sha256(canon(steps[k])) };
        if (got.name !== name || got.sum !== sum) {
          p.push(`${where(f, 'upload', k + 1)}: ${JSON.stringify(got.name)} sha256 ${got.sum}, pinned ${JSON.stringify(name)} sha256 ${sum} (${UPLOAD_PIN_HOW})`);
        }
      }
    }
    steps.forEach((s, k) => {
      if (isMap(s)) for (const key of keys(s)) if (!STEP_KEYS.includes(key)) p.push(`${where(f, 'upload', k + 1)}: key ${key} (not a step key GitHub reads as written)`);
    });
    if (!same(steps[0], { ...GUARD_STEP })) p.push(`${where(f, 'upload', 1)}: must be the run-attempt guard (${GUARD_STEP.name})`);
    if (!isCheckout(steps[1]) || !isExactUses(steps[1], UPLOAD_CHECKOUT)) {
      p.push(`${where(f, 'upload', 2)}: must be exactly the checkout (name ${JSON.stringify(UPLOAD_CHECKOUT.name)}, uses ${UPLOAD_CHECKOUT.uses}, with exactly ${JSON.stringify(UPLOAD_CHECKOUT.with)}; no other key)`);
    }
    if (!isExactUses(steps[2], UPLOAD_NODE)) {
      p.push(`${where(f, 'upload', 3)}: must be exactly Set up Node (uses ${UPLOAD_NODE.uses}, with exactly ${JSON.stringify(UPLOAD_NODE.with)}; no other key)`);
    }
    steps.forEach((s, k) => {
      if (isMap(s) && 'uses' in s && !UPLOAD_ACTIONS.includes(s.uses)) {
        p.push(`${where(f, 'upload', k + 1)}: uses ${JSON.stringify(s.uses)} is not one of the actions upload may use (UPLOAD_ACTIONS, tools/lib/wfrules.mjs: ${UPLOAD_ACTIONS.join(', ')}); every action of the job runs before the wait`);
      }
    });
    const wait = { name: WAIT_STEP_NAME, env: { ...WAIT_ENV }, run: WAIT_RUN[f] };
    // yamlsub keeps a plain scalar's text; a block run would end in a line break, so the run is compared with and without one.
    const s4 = steps[3];
    const runOk = isMap(s4) && (s4.run === WAIT_RUN[f] || s4.run === `${WAIT_RUN[f]}\n`);
    if (!isMap(s4) || !same(sorted(keys(s4)), ['env', 'name', 'run']) || s4.name !== wait.name || !same(canon(s4.env), canon(wait.env)) || !runOk) {
      p.push(`${where(f, 'upload', 4)}: must be exactly the step ${WAIT_STEP_NAME} (env exactly GH_TOKEN: \${{ github.token }}, run exactly ${JSON.stringify(WAIT_RUN[f])}, no if, no continue-on-error), right after Set up Node`);
    }
    const waits = steps.filter(isWaitStep).length;
    if (waits !== 1) p.push(`${where(f, 'upload')}: ${waits} steps named ${WAIT_STEP_NAME}, expected exactly one`);
    steps.forEach((s, k) => {
      if (k < 3 || !isMap(s)) return;
      if ('continue-on-error' in s) p.push(`${where(f, 'upload', k + 1)}: continue-on-error (a failed step, the wait included, must end the job)`);
      if (k === 3) return;
      const c = typeof s.if === 'string' ? STATUS_FN_RE.exec(s.if) : null;
      if (c) p.push(`${where(f, 'upload', k + 1)}: if calls ${c[1]}() (it would run after a failed wait)`);
      else if ('if' in s && typeof s.if !== 'string') p.push(`${where(f, 'upload', k + 1)}: if is not text`);
    });
  }
  return [...new Set(p)];
}

export const RULES = Object.freeze({
  'C-WF1': cwf1,
  'C-WF2': cwf2,
  'C-WF3': cwf3,
  'C-WF4': cwf4,
  'C-WF5': cwf5,
  'C-WF6': cwf6,
  'C-WF7': cwf7,
  'C-WF8': cwf8,
  'C-WF9': cwf9,
  'C-WF10': cwf10,
  'C-WF11': cwf11,
  'C-WF12': cwf12,
  'C-WF13': cwf13,
});
