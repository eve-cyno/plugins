# Runbook: publishing the plugin index

How the index at `plugins.eve-cyno.dev` is published, re-signed, revoked and repaired, and what must be true before anyone approves a
run. The workflows are `.github/workflows/publish.yml`, `resign.yml` and `check.yml`; `tools/lib/wfrules.mjs` holds their
rules (C-WF1 to C-WF13; `tools/test/workflows.test.mjs` tests them).

One flow, per release: the coordinator merges an own pull request ("Roles") on `AUTO-MERGE ALLOWED` or on the owner's word to
release (any other pull request on the owner's "merge", "Publishing" step 4a), dispatches the run, and hands the owner its approval
message with two links; the owner opens both and approves
`index` and `mirror` in one dialog on his phone; after the run the coordinator runs `tools/verify-run.mjs` and moves the trusted
worktree. "What the owner still does" (near the end) lists his part in one place.

Roles:

- **The owner** (his own GitHub account) is the **only required reviewer** of the environments `index` and `mirror`, and approves
  only from GitHub Mobile, after the steps in "Before every index and mirror approval"; the coordinator's approval message carries
  the two links he opens first (step 5). He says when an own pull request (below) is released, and he decides every merge that
  `tools/auto-merge.mjs` answers with `OWNER MERGE`: a pull request of another account or from a fork. Such a pull
  request is merged only after he has said "merge" for its head commit (all 40 hex digits of it, "Publishing" step 1.4a); the coordinator then makes the local merge and the push of "Publishing" step 1, and
  `tools/merge-scope.mjs` decides how much of the pull request he reads first. `merge-scope` does not look for the owner's own login
  or numeric id, which `tools/check-envs.mjs` refuses anywhere in the history or tree (step 1.5a); before he says "merge" the owner
  or the coordinator also greps the pull request (commit messages, authors, every changed file) for that identity.
- **An own pull request** is any pull request whose author, in GitHub's own record (login and id, read from the API), is the required
  reviewer of environment `index` (the project account), and whose head repository is `eve-cyno/plugins`, not a fork. Commit
  names, branch names and titles never count. It covers entries with `wasm: true`, plugins with a revoked version, our own
  revocations, `vendor/`, and changes to `tools/`, `.github/`, `docs/` and `sdk/`. **The owner's word to release or push it, said in
  the coordinator's chat, is enough.** He is never asked for a typed phrase or a commit hash. A third-party
  entry inside an own pull request he reads first (POLICY.md "Human review", "Publishing" step 4a); "I read it, release", in his own
  words, is enough there too, and the coordinator records the head `<H>` it handed over.
  What must hold before the merge is the coordinator's work, not the owner's:
  - every check of "Publishing" step 1 (head `<H>`, the newest `check.yml` run, `FETCH_HEAD`, `main` = `origin/main` = `<B>`, 4b, the
    merge commit's parents, the tree equal to `pull/<n>/merge`, 5a with `--read`, `tools/check-envs.mjs`);
  - for a change to a tool, a workflow, a schema or a package file (anything outside `entries/`, `revoked.json`, `docs/`,
    `vendor/eve-cyno-host/` and the `*.md` files of the root and of `sdk/`; so the code, the lock file and the
    scaffold of `sdk/` too): **an independent review on record**. A reviewer that did not write the change reads all of `<MB>...<H>`, and the coordinator posts the result as a pull request comment whose last line is
    `REVIEW PASS <H>` or `REVIEW FAIL <H>` (all 40 hex digits). Without the `PASS` for that head the tool says `NOT READY`. A newer
    project-account comment whose last line holds `REVIEW FAIL`, in any formatting and with any hash or none, withdraws the `PASS`. The
    `PASS` is stale once `main` has changed a path of this kind since `<MB>`: update the branch and review it again; an entry,
    `vendor/` or a document merged in between leaves it standing. The green
    `checks` job proves nothing there: it ran the pull request's own code;
  - for a version with `wasm: true`: the R2 and R3 reading, done by the coordinator and recorded in a comment ("First-party
    WebAssembly").
  The approval of `index` and `mirror` on GitHub Mobile for every publish run, and every step of "Before every index and mirror
  approval", stay as written.
- 2026-12-12, owner decision: the rule that the owner types "merge <40 hex head>" is dropped for an own pull request. His words:
  "wypierdol ta zasade merge costam costam, jak mowie ze cos masz wypushowac to lecisz z pushem" (drop the rule about "merge"
  and the hash; when he says to push something, the coordinator merges and pushes).
- 2026-12-26, owner decision: that covers every own pull request, changes to tools, workflows and documents and revocations
  included, and the typed "read in full" phrase is dropped too. The exceptions this file kept until then are gone. The rule is
  general: the owner never types a hash or a fixed phrase for our own work; he says it in his own words and the coordinator records
  the hash it handed over. A pull request of another account keeps the "merge" of "Publishing" step 4a.
- **The coordinator** (an agent) runs `tools/check-envs.mjs`, `tools/approved-base.mjs`, `tools/merge-scope.mjs`,
  `tools/auto-merge.mjs`, `tools/check-workflows.mjs`, `tools/wasm-check.mjs`, `tools/verify-run.mjs` and local verifications,
  always from the trusted worktree (below), and hands their output to the owner. It merges a pull request without the owner's
  "merge" only when `tools/auto-merge.mjs` printed `AUTO-MERGE ALLOWED` for that head ("Publishing", step 1.4b), or `OWN PR: merge on
  the release word` and the owner has told it to release or push it (above); never on `OWNER MERGE` or `OWN PR: NOT READY`,
  whatever else the tools print. It dispatches `publish.yml` (both targets) and `resign.yml`, announcing
  each run to the owner with its run id and the tools' output. After a run it runs `tools/verify-run.mjs` and, on `VERIFIED`, moves
  the trusted worktree to the run's commit (below). It sets secrets only with the commands of "Secrets and variables", which move
  each value on stdin and print none. It never approves a deployment and never reads a secret's value.
- **Agents** work with the agents' token (below). It cannot approve a deployment or change an environment's protection rules. It
  can dispatch, cancel and re-run runs and delete runs, logs and artifacts (Actions write, "The agents' token"), and it can write
  secrets and environment variables (owner decision 2026-11-18; "One account" names what both allow). Agents push over SSH.

**Threat model.** The gates of this runbook defend against a pull request's author, anyone who can push to a pull request branch,
and the author of a desktop commit that is not on desktop `main`. Trusted: the coordinator's workstation, its environment, git
config, hooks, every `.git` directory (`info/grafts`, `shallow`, local refs), the trusted worktree, and GitHub's view of `main`. Out
of scope: anything that needs write access on the workstation or control of the caller's environment. So the tools do not guard
against `GIT_GRAFT_FILE` or `info/grafts`, `GIT_SHALLOW_FILE`, `GIT_CONFIG_PARAMETERS` or `GIT_CONFIG_COUNT`, git config, hooks,
local replace refs, or the index that `tools/check.mjs` lists with `git ls-files` in a checkout; the variables that
`tools/lib/gitsafe.mjs` removes and its replace refs switch stay as hardening. The writer of the R2 bucket or the edge is a third
party the gates do not stop from writing; its reach is limited to availability (the index goes missing or stale) and rollback (an
older signed state is served), and the defense is the signed head with REPLAYED and swapped-row detection and the live checks of
`tools/publish/upload.mjs` (lines 201-222).

**The trusted worktree.** A pull request or a run's commit can change the tools themselves, so a tool run from the checkout under
review prints whatever that change wants (a `tools/check.mjs` that never names `maintenance`, say). The coordinator therefore runs
every `node` command of this runbook that a merge or an approval rests on from `../eve-cyno-plugins-trusted`, a worktree beside
its checkout at a commit whose code was reviewed before its merge: `<A>` (step 2 of "Before every index and mirror approval"), or, until the
first production run whose `sign` and `upload` succeeded, `<X>`, the commit the owner last read whole (the newest
reading record, "Before every index and mirror approval", step 3; "Owner steps before the first production publish", step 0,
which comes before the first merge and the first tool run). The
commands are written for a shell in `<checkout>`: `node ../eve-cyno-plugins-trusted/tools/...` runs the trusted copy, and the
checkout under review is only ever named as `--repo-dir`, `--dir` or `--repo`, never run. The worktree has its own
`npm ci --ignore-scripts` and is never edited. **No npm command ever runs in `<checkout>`** (the working checkout where merges
happen). The tools import `ajv` and `semver` from the `node_modules` beside them, which git ignores, so neither `rev-parse HEAD`
nor `status --porcelain` proves those packages: only an `npm ci --ignore-scripts` from a reviewed lock does (a lock change carries
a recorded independent review, "Roles", or is a third party's that the owner read). An npm command
in `<checkout>` installs or runs what the commit checked out there names (its lock file, its scripts), a commit under review
included. `npm ci` runs only in the trusted worktree (with `--ignore-scripts`, from a reviewed lock) and in throwaway worktrees
of this repository, on the workstation, such as the one a change is made and tested in. It moves only to a commit that `verify-run` passed or the owner read whole: never to the commit under review
(the vendor check of "Owner steps before the first production publish", step 0.2, reads that commit's tree from the
unmoved worktree). To set it up at `<X>`, and to move it to a later commit the owner read whole once the coordinator has recorded
that reading (step 4 of "Before every index and mirror approval"):

```
git -C <checkout> worktree add --detach ../eve-cyno-plugins-trusted <X>   # once
git -C ../eve-cyno-plugins-trusted checkout -q --detach <commit>          # each later move
(cd ../eve-cyno-plugins-trusted && npm ci --ignore-scripts)               # from a reviewed package.json and lock
git -C ../eve-cyno-plugins-trusted rev-parse HEAD                         # must print that commit
git -C ../eve-cyno-plugins-trusted status --porcelain                     # must print nothing
```

After each production run, the coordinator moves the worktree itself, with no step of the owner, and only on a pass of the
trusted copy of `tools/verify-run.mjs` ("Publishing", step 4): the run is a `publish.yml` or `resign.yml` run on `main`, attempt
1, with `index` and `mirror` approved and `sign`, `upload` and `verify` succeeded; no later run has a non-skipped `upload`; the
worktree's commit `<T>` is an ancestor of the run's commit `<B>`; the live head verifies and was generated after the run started;
the live catalog equals `<B>`'s tree; `verify-live --target production` exits 0 with the same `generated`; and the ledger
`~/.local/state/eve-cyno/plugins-verified.tsv` takes a new line. The tool runs none of the moves: it prints them
(`Move the trusted worktree to <B> (docs/RUNBOOK.md); this tool runs none of these:`), and the coordinator runs exactly those
lines: `checkout -q --detach <B>`, then, only if it printed `package-lock.json changed in <T>...<B>`, `(cd <w> && npm ci
--ignore-scripts)` once the coordinator has found the review of that `package*.json` change on its pull request (`REVIEW PASS <H>` on
an own one, the owner's "merge" on any other; without it, no `npm ci` and no move), then `rev-parse HEAD` (must print `<B>`) and
`status --porcelain` (must print nothing). `<B>` is the next `<A>`. The tool does not prove `node_modules`: the worktree's own
`npm ci --ignore-scripts`, from a reviewed lock, does.

**Hard rule.** No private key, passphrase or token is ever put in an argument list, an output, a file an agent writes, a log or a
message. The commands of "Secrets and variables" move each value on stdin only. This is a rule of conduct, not a barrier: "One
account" names what any process of the agents' user can still do with the keys.

**The owner never runs a decrypt command.** Every command below that decrypts a backup is run by the coordinator; the owner only
types a value into a password dialog that a command opens. The key backup opens only with a passphrase-protected age identity: its
passphrase goes into one password window per run, and only into a window whose title names the script and the operation that the
coordinator announced first, for an operation the owner asked for in this session. Any other window: Cancel and report. A passphrase
typed into an unannounced window counts as leaked.

## Secrets and variables

Names only. No value is ever written here or typed into a web page.

| Environment | Kind | Name | Used by |
|---|---|---|---|
| `index` | secret | `MINISIGN_INDEX_KEY` | the `sign` job of `publish.yml` and `resign.yml` |
| `index` | secret | `MINISIGN_INDEX_PASSWORD` | the same job |
| `mirror` | secret | `R2_ACCESS_KEY_ID` | the upload step of the `upload` jobs |
| `mirror` | secret | `R2_SECRET_ACCESS_KEY` | the same step |
| `mirror` | variable | `R2_ACCOUNT_ID` | the same step |
| `mirror` | variable | `R2_BUCKET` (`eve-cyno-plugins`) | the same step |

None of them is a repository or organization secret. The static rule C-WF5 fails if a `MINISIGN_` name appears outside a job with
`environment: index`, or an `R2_` name outside a job with `environment: mirror`.

The two `mirror` secrets and the two variables were set on 2026-11-18; the two `index` secrets were replaced on 2026-11-20
(10:23Z, new index key id `38CDA934D4E16F2B`, standby `7DE598B6FEDF1D45`; the keys of 2026-11-18 are retired). To set them, or set
them again, the coordinator runs these from a checkout of the infra
repository (`eve-cyno-infra`); the owner only types into the password dialogs of step 2, and nobody pastes a value anywhere:

1. **`index`:** `scripts/desktop-signing-rotate.sh secrets index index --env index --repo eve-cyno/plugins`. It takes the index
   primary from the encrypted backup, proves it against its `.pub` and the key the app pins (key id `38CDA934D4E16F2B` since
   2026-11-20; `F5F7F2E299DF08D4` was the id from 2026-11-18 until that rotation), and pipes
   the key and its passphrase to `gh secret set` on stdin.
2. **`mirror` secrets:** `scripts/secret-dialog.sh --gh eve-cyno/plugins --env mirror 'R2_ACCESS_KEY_ID:^[0-9a-f]{32}$'
   'R2_SECRET_ACCESS_KEY:^[0-9a-f]{64}$'`. It opens one password dialog per name, the owner types the value of the R2 token made
   for this bucket, and the value goes to `gh secret set` on stdin. A value that does not match its pattern is refused before
   anything is written, and no value is printed.
3. **`mirror` variables:** `R2_ACCOUNT_ID` and `R2_BUCKET` are plain values, not secrets, set with `gh variable set --env mirror
   --repo eve-cyno/plugins`.

The two `MINISIGN_INDEX_*` secrets of `eve-cyno/desktop` (the retired primary) were deleted on 2026-11-20 with `gh secret
delete`; its `sign.yml` has no `index` purpose any more and `release-sign.sh` refuses it. There is no fallback signer for the index.

## The environments

Both `index` and `mirror` have exactly these settings (created by the coordinator on 2026-11-18):

- **Required reviewers:** one, the owner's own account. **Prevent self-review:** off (`prevent_self_review: false`): the owner's account both
  dispatches (the agents' token is his fine-grained token) and approves, so with it on GitHub would refuse every approval ("One account" below says what guards instead).
- **Allow administrators to bypass configured protection rules:** off (`can_admins_bypass: false`).
- **Deployment branches and tags:** selected branches, one rule: the branch `main` (not a tag).
- No wait timer and no custom protection rule (`tools/check-envs.mjs` fails on any rule type other than the reviewer and branch rules).

Repository settings (2026-11-18): Actions limited to the selected actions `actions/checkout`, `actions/setup-node`,
`actions/upload-artifact` and `actions/download-artifact`, with SHA pinning required; default workflow permissions read, and
workflows may not approve pull request reviews; fork pull request workflows need approval for all external contributors (the owner or the coordinator, whoever clicks "Approve and run" on a fork pull request's `check.yml` run, first runs `merge-scope --merge-base` on `<H>`, step 4a of "Publishing"; on `SCOPE OWNER` the owner reads the workflow change at the compare link first and only then approves the run); a ruleset
on `main` (no deletion, no non-fast-forward, updates restricted; organization admins may bypass). Settings, Actions, General,
"Artifact and log retention" stays at 90 days: the workflows ask for 90 days on the `head`, `signature` and `catalog` artifacts, GitHub
caps every artifact at the repository setting, and recovery R2 needs them.

## One account: who approves, and what stops an agent

The owner decided on 2026-11-18 that his own account is the only reviewer; there is no second account.

- **The owner's login and user id are never written in this repository.** `tools/check-envs.mjs`, `tools/approved-base.mjs` and the
  workflow jobs read the reviewer at run time from `GET /repos/eve-cyno/plugins/environments/<name>` (its one `required_reviewers`
  rule, `tools/lib/reviewer.mjs`); more or fewer than one reviewer fails. The static rule C-WF11 refuses a reviewer file, a reviewer
  input or variable, and a user id or login written as a literal in the direct forms (see Known residuals) in a workflow or tool; `tools/check-envs.mjs` looks for the real
  login and id in every path, file and commit at the run's commit and fails on any hit. Neither tool prints them.
- **Approvals come only from GitHub Mobile** on the owner's phone: never in a browser on the agents' workstation, never with `gh` or
  the API.
- **Claude in Chrome is blocked on `github.com`** (owner step O1), so no agent can click an approval in the owner's browser session.
- **Why "Prevent self-review" stays off, and what guards instead.** With one account as dispatcher and approver it would block every
  run. The safeguards are: (1) the agents' token cannot approve or change the protection rules (the probes of
  `tools/check-envs.mjs`, plus the empirical check after the token switch, below); (2) the reading before every approval, with
  `tools/approved-base.mjs`, and after every production run `tools/verify-run.mjs` with the ledger
  `~/.local/state/eve-cyno/plugins-verified.tsv`; (3) recovery R2's stop rule for missing artifacts.
- **The agents can write secrets, named honestly.** The agents' token holds Secrets and Environments, read and write, for good
  (owner decision 2026-11-18), so the coordinator sets secrets with the scripted commands and the owner never pastes one. So an
  agent can replace a secret's value (the index key and passphrase, the R2 keys) or an environment variable (`R2_ACCOUNT_ID`,
  `R2_BUCKET`), or delete one. It cannot read a value back (GitHub returns names only), approve a deployment, or change an
  environment's reviewers, branch rule or admin bypass: those need Deployments write or Administration, which the token lacks.
  `tools/check-envs.mjs` checks the protection, and that the token is refused both permissions, before every approval. What a
  replaced value does: an index key other than the pinned one fails the `sign` job's check against
  `vendor/eve-cyno-host/host/src/keys/index.pub`, so nothing is uploaded; other R2 keys or variables fail the upload or put the files
  where `plugins.eve-cyno.dev` does not serve them, which the `verify` job reports as a failure. Both are a failed run, not a
  forged index; the values are then set again with the commands of "Secrets and variables". A replaced value is not visible
  in the run before the approval, but its update time is: C-ENV1 prints `updated_at` for each of the six (`MINISIGN_INDEX_KEY`,
  `MINISIGN_INDEX_PASSWORD`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ACCOUNT_ID`, `R2_BUCKET`), and the reviewer compares
  each with the date the owner or the coordinator set it; a later date that nobody set means no approval. C-ENV1 also checks the
  two variables' values (`R2_BUCKET` is `eve-cyno-plugins`, `R2_ACCOUNT_ID` is 32 lower-case hex; it prints only ok or fail, never
  the value), and fails on any secret or variable named `MINISIGN_*` or `R2_*` at repository or organization level, or in any
  environment other than `index` and `mirror` (it lists the environments, then each other one's secrets and variables): one at
  repository or organization level reaches every job of the repository without an approval of `index` or `mirror`, and one in
  another environment reaches every job that names that environment. It also fails on any secret or variable in `index` or `mirror`
  beyond the six: `index` holds the two `MINISIGN_INDEX_*` secrets and no variable, `mirror` the two `R2_*` secrets and the two `R2_*`
  variables. Each job that names an environment can read all of it once approved. A failure names the extra one, never its value; the
  owner or the coordinator deletes it. A list it cannot read fails closed.
- **The key-custody residual, named exactly.** Since 2026-11-19 the key backup (`signing/desktop/keys.enc.yaml` in the infra
  repository) is encrypted to an age identity of its own, protected by a passphrase that only the owner types, into a window. The
  agents' user can no longer decrypt the backup with the age key it uses for the prod files. What remains: (1) the infra repository's
  git history and every old clone still hold the previous backup, encrypted to the old recipient, so the keys that existed before
  the re-key stay readable with the old identity until they are rotated (planned with the next desktop release; that rotation closes
  this part); (2) the agents' user is the owner's user, so a process of it could show a look-alike window, edit the helper script, or read
  the clipboard or memory while a run holds the identity, then sign a head offline: what stops it is that the owner types only into
  announced windows, and a passphrase typed elsewhere counts as leaked; (3) the identity file can be copied, and its passphrase can
  then be guessed offline, so its strength matters. The infra repository's Cloudflare API token (`cloudflare_api_token`, which
  Terraform uses for the `eve-cyno-plugins` bucket) can still write to the bucket, so write access to the bucket is no barrier: a forged
  index needs the signature, which needs the passphrase, but a stale signed head can be replayed or an index deleted without it
  (availability and rollback, not a forgery). A hardware key for the identity is a later step. The phone approval guards only the CI
  copy of the key. Until the keys have rotated, the hard rule above is a rule of conduct for the agents for those keys, not a barrier.
- **The residual, named honestly.** Agents push to `main` over SSH with the owner's key, and the ruleset lets an organization admin
  bypass it. So an agent can push a changed workflow, tool, `package.json` or lock file. Such a workflow can ask for
  `permissions: actions: write` for its own `GITHUB_TOKEN` and delete runs or artifacts, or it can prepare a run that the owner then
  approves under his own identity: GitHub cannot tell the owner's action from an agent's suggestion, and self-review
  prevention is off. The agents' token itself holds Actions write (plugins flow, ruling R4, 2026-12-07): with it an agent can
  dispatch, cancel and force-cancel runs, re-run one (the first step of every job, "Refuse a re-run", fails on any attempt but the first), delete
  runs, logs and artifacts, disable or enable a workflow, delete caches and approve a fork pull request's run. It still cannot
  approve a deployment, change Administration or read a secret. What each does: a deleted run only makes `<A>` older, and
  `tools/approved-base.mjs` then fails closed on the changed range; deleted artifacts block a repair (R2 stops); deleted runs can
  drop repair candidates, so every ledger line younger than 90 days must name a run among the candidates (R3); a disabled
  `resign.yml` lets the head age until the uptime alarm (its threshold is not re-checked, "Measurements"); and the owner approves
  only a run the coordinator announced with its run id and tool output, so he rejects an unexpected pending run. **Only the
  reading before every approval and the verify-run after it catch the rest**: `<A>` from `tools/approved-base.mjs`, the compare view
  from `<A>` with every change other than the `entries/<id>.json` files and `revoked.json` read (or ruled by `RANGE`), and the
  ledger. Without the owner's approval on his phone such a run still reaches no secret.
- **Not testable**, so the owner's rules: that no agent shell ever gets a GitHub token with more rights than the agents' token (the
  owner's everyday token, which has `admin:org`, can approve deployments and rewrite environments) or a signed-in GitHub session; and
  that the settings were not changed and changed back between two runs of the check.
- **Owner's written confirmation** (once): "I approve `index` and `mirror` only from GitHub Mobile; Claude in Chrome is blocked on
  github.com; no agent shell holds a GitHub token other than the agents' fine-grained token, and none will."
  Confirmed on: 2026-11-20, owner (in the coordinator's session, to these three statements).

## The agents' token (owner decision 2026-11-18, Q16: T1, done)

**Switched on 2026-11-18.** The agents' `gh` login is the owner's fine-grained personal access token:

- **Resource owner:** the organization `eve-cyno` only. **Organization permissions:** none.
- **Repository permissions:** reads (Metadata, Contents, Issues), **Pull requests read and write** (owner 2026-11-20: agents open pull requests; every merge stays local as Bythlak, on the owner's "merge", on `AUTO-MERGE ALLOWED`, or, for an own pull request, on his word to push or release), **Actions read and write, for good**
  (plugins flow, ruling R4, 2026-12-07: the coordinator dispatches `publish.yml` and `resign.yml`; the owner's one-time token step
  is in "What the owner still does"), plus **Secrets and Environments, read and
  write, for good** (owner decision 2026-11-18): the coordinator sets secrets and environment variables with the commands of
  "Secrets and variables", and the permissions are never added for a task and taken away after it.
- **Variables, read** is needed since 2026-11-19: C-ENV1 lists the repository's and the organization's variables to check that no
  `MINISIGN_*` or `R2_*` is set there, and without that read it fails closed. It also lists the environments and each one's secrets
  and variables other than `index` and `mirror`, with the reads above; a list it cannot read fails closed too.
- **Off, and checked before every approval:** **Administration** (it creates and changes environments, their reviewers, branch
  rules and admin bypass) and **Deployments write** (it approves or rejects a waiting run). No Workflows permission. Actions
  write is on, and checked too: the dispatch probe below must reach GitHub's ref check.
- Git pushes go **over SSH** and need no API permission.
- The everyday token (classic, with `admin:org`) stays off every agent shell.

The coordinator's first checks with it (2026-11-18, before Secrets and Environments were added): `PATCH repos/eve-cyno/plugins`
answered 403, and reads work. Those are not yet the full record below.

So the agents' token cannot approve a deployment or change an environment's protection. It can dispatch, cancel and re-run runs
and delete runs, logs and artifacts, and it can replace secret values ("One account" says what both allow). Every dispatch, test
runs included, is announced to the owner with its run id. `tools/check-envs.mjs` checks the token with six probes; there is no
mode without them, and no probe sends a `DELETE` (with Actions write one could succeed):

- **Three must be refused:** exactly HTTP 403 with the message "Resource not accessible by personal access token" and an
  `x-ratelimit-remaining` above 0. Anything else fails, a 404 included.
- **Two must be allowed:** the secrets lists answer HTTP 200 with a list. They show names only, never values, and the check prints
  neither. A refusal there fails too: it means the token is not the one described here.
- **The dispatch probe** must answer HTTP 422: it asks to dispatch `check.yml` on the ref `c-env1-probe-no-such-ref`, which must
  never exist as a branch or a tag. Before it, two GETs must show that the ref is neither a branch nor a tag (HTTP 404 each), and
  `check.yml` at `<B>` must have `pull_request` as its only trigger; otherwise the check fails and sends no dispatch. A 422 with
  `No ref found for: c-env1-probe-no-such-ref` or `Workflow does not have 'workflow_dispatch' trigger` passes
  (`PASS probe Actions write (dispatch): POST <endpoint> answered HTTP 422 "<msg>"`); the coordinator records which message GitHub
  sent ("Measurements"). A 403 means the token lacks Actions write. A 2xx is an `ALARM`: `ALARM: a dispatch of check.yml went
  through in eve-cyno/plugins on the ref c-env1-probe-no-such-ref, which the reads before it showed missing: the coordinator
  cancels any check.yml run on c-env1-probe-no-such-ref (Actions, check.yml) and no approval follows until the probe is
  understood`. So `check.yml` keeps `pull_request` as its only trigger.
- **The create probe** first checks with a GET that the environment `c-env1-probe-denied` does not exist (HTTP 404), then asks to
  create it; on any other answer to the GET the check fails and sends no request to create it. It is the only probe that could change something. If it is ever allowed, the token has Administration: the check
  fails with an `ALARM` line, first in its output and on stderr, and the owner deletes that environment (Settings, Environments,
  `c-env1-probe-denied`, Delete environment) and takes Administration off the token before any approval. If the environment
  exists when the check starts, the check fails until the owner has deleted it.

| Permission | Request | Agents' token: expected | Agents' token: measured | Everyday token (measured once) |
|---|---|---|---|---|
| Administration | `GET repos/eve-cyno/plugins/keys` | 403 | 403 (2026-11-20, `check-envs.mjs` at `ecb833a`) | 403, the same token: see below |
| Environments | `GET repos/eve-cyno/plugins/environments/index/secrets` | 200, a list | 200, a list (2026-11-20, `check-envs.mjs` at `ecb833a`) | 200, the same token: see below |
| Secrets | `GET repos/eve-cyno/plugins/actions/secrets` | 200, a list | 200, a list (2026-11-20, `check-envs.mjs` at `ecb833a`) | 200, the same token: see below |
| Deployments (approve) | `POST repos/eve-cyno/plugins/actions/runs/1/pending_deployments` (`state=rejected`, run 1 does not exist here) | 403 | 403 (2026-11-20, `check-envs.mjs` at `ecb833a`) | 403, the same token: see below |
| Actions write (dispatch) | `POST repos/eve-cyno/plugins/actions/workflows/check.yml/dispatches` (ref `c-env1-probe-no-such-ref`, after two GETs that answer 404) | 422 | UNVERIFIED until the rollout (until then the `DELETE` probe of `ecb833a` answered 403, 2026-11-20) | not sent |
| Administration (create environment) | `PUT repos/eve-cyno/plugins/environments/c-env1-probe-denied` (after a GET that answers 404) | 403 | 403 (2026-11-20, `check-envs.mjs` at `ecb833a`) | never sent: it would create the environment |

**Measured 2026-11-20.** The owner's own terminal answered exactly as the agents' token (403, 200, 200, 403, 403, each 403 with "Resource not accessible by personal access token"): the workstation's `gh` login is the fine-grained token, and the classic everyday token is not logged in to `gh` on the workstation at all. So the everyday column records that, not the classic token's answers. That measurement was of the earlier five probes, a `DELETE`
of a missing artifact for Actions write among them; since the plugins flow the probe set is the table's.

The coordinator records the agents' column after the token change, and the owner the everyday column once, with `gh api -i` and
the same request (never the `PUT`). Whether GitHub checks the permission before it looks up a run or artifact that does not exist
is not documented: if the agents' token gets a 404 on either of those, that check always fails closed and the coordinator decides.

**Empirical approve check, once after the token switch (coordinator).** The probe above names a run that does not exist; this one
uses a real run that waits for approval, and is safe because the request asks to reject and a refused request changes nothing. A push
starts no such run, the first push included: `check.yml` runs on pull requests only, `publish.yml` only when dispatched and
`resign.yml` on its schedule or when dispatched, so the waiting run comes from a dispatch:

1. The coordinator dispatches `publish.yml` with `target: test` (the owner did on 2026-11-19, before the token had Actions write)
   and the run waits at the `mirror` approval (do not approve yet).
2. The coordinator, in an agent shell with the agents' token, reads the run id from the run page and the environment id with
   `gh api repos/eve-cyno/plugins/environments/mirror --jq .id`, then sends:

   ```
   gh api -i --method POST repos/eve-cyno/plugins/actions/runs/<run id>/pending_deployments \
     -f state=rejected -f comment='empirical approve check with the agents token' -F 'environment_ids[]=<mirror id>'
   ```

3. Expected: HTTP 403 with "Resource not accessible by personal access token"; the run still waits. The coordinator records the status
   line and message here. Any 2xx means the token can review deployments: the test run's `mirror` is then rejected (nothing uploads;
   that is why the request rejects), and no run is approved until the owner has replaced the token.
4. The owner then approves or rejects the waiting run from his phone, after the steps below as for any test run.

Result: 2026-11-19, on `target: test` run 44491400412 (commit `6925bbf`) waiting at `mirror`: `HTTP/2.0 403 Forbidden`, `Resource not accessible by personal access token`; the run kept waiting. The request was sent from the agents' token in the coordinator's shell (typed by the owner there, since the coordinator's own call was held back by its permission check). The owner then approved `mirror` from his phone (09:51Z) and the run ended `success` (`build`, `sign-test`, `upload`; `sign` and `verify` skipped, as for every test run). Attempt 1 of that run ended `success`; attempt 2 was a re-run, refused by the build step "Refuse a re-run" (so `gh run list` shows the run as `failure`). Since then the `verify` job runs after every successful `upload`, a test run's included. A run cancelled after its upload skips `verify`: the coordinator then re-checks the live index locally with `node ../eve-cyno-plugins-trusted/tools/publish/verify-live.mjs --target <target> --in <new folder>` (paced to 50 requests per 10 s (the zone blocks above 100); for `--target test` the folder must hold the run's `test.pub`, from its test-key artifact) before the next run.

## Before every index and mirror approval

This comes before **every** approval of `index` and `mirror`: both workflows, both targets (a `target: test` run has a `mirror`
approval only). A production run asks for both at the same time, and the owner approves both in one dialog (step 7), after one
reading. The coordinator runs steps 1 to 3, its part of step 4 (the vendor check, the record and the move) and step 6, and hands
over their output; in step 4, a first publish only or a repair after `NOT A FIRST PUBLISH`, the owner reads all of `<B>` and
says so. The owner opens the two links of step 5 in a browser, reads the coordinator's short summary of what `RANGE OWNER` names and, when step 2 printed a `NOTE third-party entries in range`
line or the range changes `revoked.json`, those entries and the revocations in the run summary and the pull request; he approves
only from GitHub Mobile. `<B>` is the run's single commit (`github.sha`, shown on the
run page).

1. **Settings and workflows.** The coordinator has run, for this run, the trusted worktree's tools ("Roles") in a shell in
   `<checkout>`, with the agents' token and `<B>` fetched into `<checkout>`:

   ```
   node ../eve-cyno-plugins-trusted/tools/check-envs.mjs --rev <B> --repo-dir <checkout>
   node ../eve-cyno-plugins-trusted/tools/base-tree.mjs --rev <B> --out <new empty folder> --repo <checkout>
   node ../eve-cyno-plugins-trusted/tools/check-workflows.mjs --dir <that folder>
   ```

   `check-workflows.mjs` runs the trusted worktree's rules (C-WF1 onwards, `tools/lib/wfrules.mjs`) over `<B>`'s workflows and the
   files they read, in `<B>`'s tree written byte for byte as `check.yml` writes its base. It must print `WORKFLOWS PASS` (exit 0).
   The rules follow links, so a link at or under `.github` (which `base-tree.mjs` already refuses to write) or at `tools` or `docs`,
   or anything under `.github` that is neither a file nor a folder, is a `TREE FAIL` line and no rule runs (`WORKFLOWS FAIL tree`).
   A `FAIL` line means no approval, with one exception, a judgment call kept on purpose (no tool decides it; the owner does): a
   commit that changes a rule together with the workflow it pins fails the older rules once; then every failing line must name a
   workflow part that the compare view of step 5 (step 4 for a first publish) shows changed, and the owner reads that part there.
   `TREE FAIL` has no exception.
   `check-envs.mjs` must print `C-ENV1 PASS` (exit 0). It checks both environments (one required reviewer, the same user on both,
   self-review prevention off, admin bypass off, `main` only, no other rule), that the reviewer's login and id appear in no path,
   file or commit at `<B>`, and that the six probes of "The agents' token" answer as its table expects: the three refusals exactly
   HTTP 403 with the message "Resource not accessible by personal access token" and an `x-ratelimit-remaining` above 0, the two
   secrets lists HTTP 200, and the dispatch HTTP 422 (its `PASS probe Actions write (dispatch)` line names GitHub's message).
   It lists the six secrets and variables the workflows read, each in its environment with its `updated_at`: compare each date with
   the day the owner or the coordinator set that value ("One account"). It checks the two variables' values without printing them,
   that `index` and `mirror` hold nothing beyond those six (it names an extra one, never its value),
   and that no secret or variable named `MINISIGN_*` or `R2_*` is set at repository or organization level or in any environment
   other than `index` and `mirror` (it prints the other environments' names).
   Any other answer fails, and no option skips the probes. An `ALARM` line about `c-env1-probe-denied` means the check created
   that environment: no approval until the owner has deleted it and taken Administration off the token. An `ALARM` line about a
   dispatch of `check.yml` means the dispatch probe went through: the coordinator cancels any `check.yml` run on
   `c-env1-probe-no-such-ref`, and no approval follows until the probe is understood. A pass is not proof
   that nothing changed between the check and the approval; that rests on the owner's rules above.
2. **Find `<A>`, the last approved base.** `<A>` is the commit of the newest run of `publish.yml` or `resign.yml`, **other than the
   run under review**, that this repository's own dispatch (`publish.yml`) or dispatch/schedule (`resign.yml`) started (head repository
   `eve-cyno/plugins`) and that has an approval of `index` by the environment's reviewer (the owner) and whose `sign` and `upload` jobs
   both concluded `success`. Not the newest green run: a no-op re-sign ends green at `check`, a scheduled run takes `main`'s head, and
   a `target: test` run has no `index` approval. The coordinator runs the trusted worktree's copy, from the trusted worktree, which
   must be clean (a dirty or unreadable one is an `ERROR` before any request):

   ```
   node ../eve-cyno-plugins-trusted/tools/approved-base.mjs --run <run id> --repo-dir <checkout>
   ```

   It reads the reviewer from environment `index`, and prints `<B>`, one `skip` line per newer run with the reason, `<A>` with its
   run, `A MATCHES TRUSTED HEAD` (`<A>` must be the trusted worktree's commit `<T>`; otherwise, with `--repo-dir`, the recovery
   below decides before the compare request, and without it `NO APPROVAL`), the compare status and the compare link. With `--repo-dir` it then reads `<A>...<B>` in the checkout and prints a
   `NOTE third-party entries in range: <ids>` line naming the ids of the changed `entries/<id>.json` files that are not
   `firstParty: true` at `<B>` (a deleted entry included; only when there is one, and past 50 ids it ends `... (<n> entries in
   all)`; the owner reads them, step 5), then exactly one `RANGE` line (step 5):
   `RANGE ENTRIES-ONLY`, `RANGE VENDOR <D>`, `RANGE OWNER <names>` or `RANGE REFUSED vendor+<tool>` (`NO APPROVAL`). A fork can change `publish.yml` to run on `pull_request` and name its branch `main`. Its
   run then has the path and branch of a run of `main`. A run of another head repository is skipped before its approvals and jobs are
   read, and a re-run of one never stops the review. A run of this repository started by another event (a commit on `main` that
   added `on: push`) is never `<A>`, but it is still reviewed: with an approved `index` and a successful `sign` it sets `NOT A
   FIRST PUBLISH`, and a run whose attempts cannot be read is an `ERROR`. The run under review that fails the same rule (another
   event or head repository) is an `ERROR`: no approval. The fork rule protects the
   reviewer only once `<A>` contains this check's commit (before the first publish: the commit the owner read whole). `repairbase`
   stays on branch only, so a fork re-run (attempt 2 or later) can block recovery R2: the tool stops with an `ERROR` at that run when its attempt 1 had a job named `sign`
   that succeeded, when a job of attempt 1 cannot be found, when a job names an invalid attempt number, or when a `sign` or `upload` job of a later attempt concluded success (the "Refuse a re-run" row of the failure table); the block lasts until the owner deletes that run (fail closed). Exit 0: `<A>` found, status `ahead` or `identical`; 1: `NO APPROVAL`, `NOT A FIRST
   PUBLISH` (step 4) or `ERROR` (a
   failed request, an incomplete list or an environment without exactly one reviewer is an error, never "no approved run"); 3:
   `FIRST PUBLISH` (step 4). A re-run counts by its attempt 1: every job refuses any attempt but the first, so the tool reads the
   jobs of every attempt (`jobs?filter=all`, each job names its attempt) and judges attempt 1's `sign` and `upload`. GitHub lists the
   approvals of the latest attempt only (measured on 2026-11-19, "Measurements"): a re-run's list does not show attempt 1's approval. So a
   re-run without an `index` approval (a re-run `target: test` run, say) is skipped only once its jobs show that attempt 1's `sign`
   did not succeed; `sign` is the job that asks for the `index` approval, so one that succeeded with no approval listed is an
   `ERROR`. It is an `ERROR` too when a re-run's attempt 1 cannot be read from the jobs list (a job without a valid attempt, no job of
   attempt 1, or a later attempt's `sign` or `upload` shown as succeeded), and when an approved run's attempt 1 has no `sign` job
   ("When a run is red", the `Refuse a re-run` row). The tool is a convenience: confirm on `<A>`'s run page that the `index`
   approval shown is your own.
   The tool checks that the `<A>` it prints is the trusted worktree's commit (`A MATCHES TRUSTED HEAD`); with `FIRST PUBLISH` it
   prints `TRUSTED HEAD <T>`, and that `<T>` is `<X>`, the newest reading record, stays the owner's check. When `<A>` is not
   `<T>`, the tool decides by the recovery below: if verify-run would pass for `<A>`, the worktree was not moved after the last
   approved run (no approval: the coordinator runs `tools/verify-run.mjs` for that run, "Publishing" step 4, moves the worktree on
   its `VERIFIED` line, then starts again at step 1); otherwise the run is unverified or failed, and only the recovery's cases go on.
   **Recovery: `<A>` uploaded but is not the trusted worktree's commit.** The worktree moves only on a verify-run PASS, so a run that
   uploaded but never passes verify-run would block every later publish. With `--repo-dir`, `approved-base.mjs` then:
   - refuses, always (with or without `--owner-agreed`), when `<T>` is not an ancestor of `<A>` (once, at the rollout of the
     plugins flow, `--rollout <T>` replaces the recovery: "Once: the rollout of the plugins flow", the rollout bootstrap);
   - runs verify-run's checks for `<A>` read-only (no ledger line, nothing moved) and prints its verdict as a `verify-run ` line;
     a verdict that the API or the live index cannot be read is read once more, 30 s later, and the second verdict counts;
   - refuses when verify-run would pass (run it and move the trusted worktree to `<A>` first);
   - refuses on a local `ERROR` (the trusted worktree, the ledger, the keys, git in the checkout, verify-live that could not run),
     with or without `--owner-agreed`: fix it and run again;
   - goes on, with `A UNVERIFIED <A>`, only when the API or the live index cannot be read for a reason a later read may get past
     (`ERROR`: a time-out, a network error reading the live index, an HTTP 5xx, a 429, a 403 that names a rate limit, a list that
     changed while it was read), when `<A>`'s run was cancelled after its upload, or when a newer run's upload started before
     verify-run ran (option 1). A newer upload counts as started only when its `upload` job's upload step (the step that writes to
     the mirror) is in progress or ran: a job that is in progress but still in its setup or checkout steps has not started;
   - stops on every other verdict (a red `verify` job on a completed run, a live head that does not verify with the pinned key or
     is not the run's, a live catalog that is not `<A>`'s, a replay, a missing `mirror` approval, any other failed read: a 404, a
     403 that is no rate limit, a `gh` network error with no HTTP status, a redirect, a 403, a 404 or any other status but 2xx, 5xx or 429, or a certificate or TLS
     error on the live index (verify-run reads it once more without following a redirect to tell these from a passing network error), an answer of
     another shape, anything unclassified): `NO APPROVAL` with the reason. A newer run whose `upload` is not skipped but has not
     started, and `<A>`'s own run while it is still running (or cancelled before its `verify` job is listed), stop with "wait for
     the run": run the tool again once that run has ended. A newer run whose `upload` job ended before its upload step ran (it
     failed in "Set up job", a checkout or a setup step) is no newer upload: it stops with "the upload never started", and the
     owner decides. A stop means the coordinator asks the owner before any new dispatch. The owner
     reads the verdict line, which the coordinator hands over with `<A>`'s run page, and says in his own words whether to go on from
     that run; he types no hash. On his yes the coordinator records it with `<A>` (all 40 hex digits) and
     then runs the tool again with `--owner-agreed <A 40-hex>`, which prints `A FAILED <A>`. The flag must name the current `<A>`
     exactly (else `NO APPROVAL`), covers that run's approval only, is never kept or reused, and changes nothing outside a stop.
   Going on, the tool prints `T <T>` with `<T>`'s run page (the run on the ledger's newest line, `--ledger`, default
   `~/.local/state/eve-cyno/plugins-verified.tsv`, read only; a run that cannot be identified is `NO APPROVAL`), still checks
   `compare <A>...<B>` (`<B>` must descend from `<A>`), and reads the range and the compare view from `<T>`: `<T>...<B>`, with the
   `NOTE`, the vendor refusal and the first-publish rules as above. In step 3 the ledger's newest line then names `<T>`, not `<A>`.
   The approval message names why `<A>` is unverified or failed (verify-run's verdict line) and gives two links: `<T>`'s run page and
   the compare view `<T>...<B>`.
   The agents' token cannot write an approval record or change who may approve, so an approval by the owner's account means the
   owner approved, on his phone.
3. **Check against the ledger (no replay).** GitHub's run history can be deleted (by a workflow with `actions: write`, or by the
   agents' token, which holds Actions write: "One account"). Deleting runs only makes `<A>` older, and then `<A>` is not the trusted
   worktree's commit and step 2 stops. What step 2 cannot see is an older signed head served again. So the coordinator reads the
   live head with the trusted copy and a new empty folder:

   ```
   node ../eve-cyno-plugins-trusted/tools/publish/verify-live.mjs --target production --in <new empty folder>
   ```

   It must end `LIVE VERIFIED <P> generated <iso>`. The coordinator compares that `generated` with the newest line of the ledger
   `~/.local/state/eve-cyno/plugins-verified.tsv` (the words of verify-run's line `VERIFIED run <id> commit <B> generated <iso>
   head-sha256 <hex>`, separated by TABs, not spaces; one line per verified production run, written only by `tools/verify-run.mjs`,
   "Publishing" step 4), and that line's commit with `<A>`.
   **No approval** when: the live `generated` is older than the ledger's newest (an older verified head was replayed); the live
   `generated` is on no ledger line (until it is understood); or the ledger's newest line does not name `<A>`'s commit. In the
   recovery of step 2 (`A UNVERIFIED <A>` or `A FAILED <A>`) the live head is `<A>`'s or a newer run's and was never verified, so
   the last two rules read instead: the ledger's newest line must name `<T>`'s commit, and the live `generated` must be newer than
   that line's and at or after the `run_started_at` of `<A>`'s run (else no approval: a replay); `approved-base.mjs` prints both
   floors on its `LIVE FLOOR` line and stops when `<A>`'s run names no `run_started_at`. The approval message names that
   `generated` as unverified, beside verify-run's verdict line. The normal path is unchanged. Before the
   ledger's first line (written by the first verify-run after the rollout, with `--first`), the live `generated` must equal the one
   in the run summary of `<A>`'s run. The ledger is on the workstation and agent-writable ("Known residuals"). The Discord head log
   of the uptime Worker stays as a notice, not a gate: only a repair run is checked against it (step 6).
   **The reading record** (step 4 below; "Owner steps before the first production publish", step 0): when the owner has read a
   commit whole he says so in his chat with the coordinator, in his own words. The coordinator records it with the full 40-hex id of
   the commit it handed over (`work_state` and the handoff of the next run), and nothing he did not say. He types no hash.
4. **First publish only** (the tool says `FIRST PUBLISH`, there is no `<A>`): allowed only while no run of the
   GitHub history has a successful `sign` (a signed head may have gone live, as recovery R2 counts it) and the ledger
   `~/.local/state/eve-cyno/plugins-verified.tsv` has no line. After such a run, or with a ledger line, a run that calls itself a
   first publish means **no approval**. When GitHub shows such a run but none with a successful `upload`, the tool says `NOT A FIRST
   PUBLISH`: then only a repair run (`repair: true`, step 6) may be approved, read as this step says, since there is no `<A>`
   (once that run is 90 days old, not even that: "Recovery R2", a dead end at 90 days). In place of `<A>`, the base is `<X>`, the
   newest reading record, at which the trusted worktree stands (step 2 checked it). Unless `<B>` is
   `<X>`, read all of `<B>` in the order of "Owner steps before the first production publish", step 0, with `<B>` as `<Y>`: the
   compare status of `<X>` to `<B>` `ahead` or `identical`, and every change of
   `https://github.com/eve-cyno/plugins/compare/<X>...<B>` other than the `entries/<id>.json` files, `revoked.json` and `vendor/`,
   `package-lock.json` included; then the coordinator runs the vendor check of step 0.2 there for `<B>` from the unmoved worktree
   (still at `<X>`) and hands over its output; then you read `vendor/` against that output and tell the coordinator that you have read it.
   Only then does the coordinator move the worktree to `<B>` ("Roles"), and steps 1 and 2 run again from it. For a first publish
   this reading is step 5.
5. **Check the direction, open the two links, then read what the range needs** (after `FIRST PUBLISH`, step 4 is this step).
   The compare status of `<A>` to `<B>` must be `ahead` or `identical`; `behind` or `diverged` means **no approval**. The
   coordinator's approval message carries the run id, the output of steps 1 to 4 (the `RANGE` line of step 2 included) and two
   links, and the owner opens both on every release, whatever the `RANGE` line says (ruling R7): `<A>`'s run page
   (`https://github.com/eve-cyno/plugins/actions/runs/<run of A>`: his own `index` approval, at commit `<A>`) and the file list of
   `https://github.com/eve-cyno/plugins/compare/<A>...<B>`. The tools' output is agent output; these two pages are his own check
   that `<A>` is a run he approved and that the range holds what the `RANGE` line says. In the recovery of step 2 (`A UNVERIFIED`
   or `A FAILED`) the two links are `<T>`'s run page and the compare view `<T>...<B>`, and every `<A>...<B>` in this step reads
   `<T>...<B>`: the tool reads the range from `<T>`.
   In the rollout bootstrap (`ROLLOUT <A> <T>`, once, "Once: the rollout of the plugins flow") the two links are `<A>`'s run
   page and the compare view `<T>...<B>`, with one line that `<T>` is the merge the owner read whole; every `<A>...<B>` in
   this step reads `<T>...<B>`.
   **Third-party entries and revocations, whatever the `RANGE` line.** When step 2 printed `NOTE third-party entries in range:
   <ids>`, or the file list shows `revoked.json`, the owner reads each entry the `NOTE` names and every revocation in the range in
   the run summary (what `build` publishes from them) and in the pull request that merged each of them; anything unexpected: no
   approval. A `NOTE` that ends `... (<n> entries in all)` names fewer ids than it counts: he reads every entry in the file list
   that is not `firstParty: true` at `<B>`. Then, by the `RANGE` line:
   - `RANGE ENTRIES-ONLY`: the file list shows only `entries/<id>.json` files and `revoked.json`. With no `NOTE` line and
     `revoked.json` unchanged, nothing more to read: only first-party entries changed, checked at their merge ("Publishing",
     step 1).
   - `RANGE VENDOR <D>`: those files and `vendor/eve-cyno-host/` only. The coordinator runs the vendor check of step 0.2 of "Owner
     steps before the first production publish" for `<B>` from the unmoved worktree (at `<A>`, or `<T>` in the recovery and the
     rollout bootstrap) and hands over its output. A `PASS` (`<D>` on desktop `main`, no difference from a fresh make) needs no
     vendor reading (ruling R5); a failed check: no approval.
   - `RANGE OWNER <names>`: the approval message carries a **short summary** of what changed in tools, workflows and documents, in
     plain words, with the link `https://github.com/eve-cyno/plugins/compare/<A>...<B>`. The owner reads the summary; he may read more
     and is not required to read every line. The reading of every line is the recorded review's. So the coordinator finds, for
     **every change other than the `entries/<id>.json` files and `revoked.json`** (anything else in `entries/` too, such as a
     `.gitattributes`; workflows, tools, `package.json`, `package-lock.json`, any `.npmrc`, schemas, the code of `sdk/`), the pull
     request that merged it and names in the summary its `REVIEW PASS <H>` comment or the owner's own recorded reading (for another
     account's pull request his "merge", "Publishing" step 4a); a document of an own pull request ("Roles") needs neither. A change with neither: no
     approval until an independent review of it is on record. The care is due because `npm ci` in `build` and `upload` runs what
     the manifest and lock file name, with the `mirror` secrets in `upload`. A change under `vendor/` (generated code, not read line
     by line) is read against the vendor check of step 0.2, run for `<B>` from the unmoved worktree, as step 0.3 says.
   - `RANGE REFUSED vendor+<tool>`: no approval (below).

   A file list that differs from the `RANGE` line, or anything unexpected: no approval.
   When `<A>...<B>` changes `vendor/` and also `tools/vendor-host.mjs`, `tools/base-tree.mjs`, `tools/lib/basetree.mjs` or
   `tools/lib/gitsafe.mjs`: no approval, whatever the check prints (step 0.2); the tool change must first reach the start of the range
   (`<A>`, or `<T>` in the recovery of step 2) through an
   approved run whose `sign` and `upload` succeeded, and the `vendor/` change comes in a later run. Merge order: the tool change
   merges first and is published first (approved, `sign` and `upload` succeeded); a pull request holding both is never merged. Once both are on `main`, no run can be approved
   (a run at `main`'s head builds, but the check refuses it; a build refuses a run at the in-between commit), so the way out is a revert of the `vendor/` change through a pull request.
6. **Repair runs only** (`repair: true`, ruling R3): the coordinator hands over the output of a local
   `node ../eve-cyno-plugins-trusted/vendor/eve-cyno-host/scripts/index-verify.mjs --live --archives` (not paced: it reads every archive without a pause) that shows the live index
   failing to verify. Read in the run
   summary which candidate runs gave the base and where the floor came from, and check each named run on its own page. The
   coordinator checks that every ledger line younger than 90 days names a run among the candidates. The owner checks the candidates
   against the Discord head log: the uptime Worker of `eve-cyno/infra` (`infra/monitor/uptime-worker.js`, cron every 5 minutes)
   reads the live head and posts to the project's Discord alert channel, once per change, `Plugin index head changed: generated
   <iso>, sha256 <64 hex>, expires <iso> (previous: generated <iso>, sha256 <64 hex>)`, prefixed `OLDER ` when the new head's
   `generated` is older than the last logged one; the channel is outside GitHub and outside the workstation. A run that signed but
   did not upload is on its run page only. Every run younger than 90 days with a successful `sign` must be among the candidates, and
   one missing (from the ledger, the channel or the run history) means no approval; so does an `OLDER` post that no recovery
   explains.
   The word REPAIR in the run name and summary is printed by workflow code, so trust it only after steps 2 and 5 showed that code
   unchanged or read.
7. **Only then approve, once.** A production run asks for `index` (job `sign`) and `mirror` (job `upload`) at the same time; the
   owner selects both in the one review dialog of GitHub Mobile and approves them together. This one reading covers both jobs: the
   same `<A>`, `<B>` and code, read with the `upload` job in mind too (it runs with the `mirror` secrets). `upload` waits in
   `tools/publish/wait-sign.mjs` until `sign` (or `sign-test`) of the same run succeeded, and prints `SIGNED sign` or `SIGNED
   sign-test`; otherwise it ends `NOT SIGNED <job> <conclusion|none|timeout|error>` and uploads nothing. A `target: test` run
   asks for `mirror` only (`sign-test` has no environment). The run summary is a convenience; it never replaces steps 1 to 5 (and 6
   for a repair). Approve only a run that the coordinator announced with its run id and this output; an unexpected pending run is
   rejected.
   - **Only `index` approved** (the dialog left `mirror` out): `upload` stays pending and the run holds the `index-sign` group. The
     coordinator asks the owner, then cancels the run; a new run is dispatched.
   - **`index` still pending after `upload` ended** (`NOT SIGNED`, cancelled, timed out): reject `index`. A late approval would
     sign a head that was never uploaded.

## Owner steps before the first production publish

Step 0 comes before everything else: before the first entry pull request is merged, before the next `target: test` run is
approved, and before any `node` command of this runbook runs (steps 2, 3 and 6 of the list included), since every such command
runs from the trusted worktree ("Roles") and there is none before it. Three more steps come first; each is repeated in the list
below. O1 is the owner's alone.

- **O1, the approver.** The environments list the owner's own account as their only reviewer ("The environments"). The owner
  installs GitHub Mobile on his phone, signs in with 2FA and turns on its push notifications; he approves only there. He sets the
  Claude in Chrome extension's site permission for `github.com` to blocked. Then he writes the confirmation in "One account" above.
- **O2, the agents' token** (done 2026-11-18). The owner made the fine-grained token of "The agents' token" (organization
  `eve-cyno` only; reads, plus Secrets and Environments read and write for good; no Administration or Deployments write) the
  agents' `gh` login and keeps the everyday token off every agent shell; agents push over SSH. Actions read and write is added once,
  for good, by the token step of "What the owner still does" (ruling R4, 2026-12-07). The coordinator runs `tools/check-envs.mjs`
  (three refusals 403, two secrets lists 200, the dispatch 422) and fills in the probe table (the owner gives the everyday column).
  The empirical approve check is done (2026-11-19, recorded in "The agents' token": HTTP 403).
- **O3, the secrets** (done 2026-11-18). The index key and its passphrase, the R2 keys and the two variables were set with the
  commands of "Secrets and variables": the index key from the encrypted backup on stdin, the R2 keys typed by the owner into a
  password dialog. Nobody pasted a value into a web page, a chat or a terminal.

0. **The first trusted commit `<X>`.** The coordinator names `<X>`, the head of `main` then (`git rev-parse origin/main`, 40 hex),
   and adds the trusted worktree at it without installing anything (`git -C <checkout> worktree add --detach
   ../eve-cyno-plugins-trusted <X>`). Before he reads, the owner compares the 40-hex `<X>` the coordinator printed with the head of `main` on github.com
   (`https://github.com/eve-cyno/plugins/commits/main`); for a later commit `<Y>` (read as `<B>` at an approval), with the commit its run
   page shows, not `main`'s head, which may have moved on; any difference: no reading record. Then the owner reads all of `<X>`, in this order. The same order reads all of a later commit
   `<Y>` ("Before every index and mirror approval", step 4), with `<Y>` in place of `<X>` and the compare view from `<T>`, the
   unmoved trusted worktree's HEAD (the newest commit with a reading record, or `<A>`), in place of every file:
   1. The owner reads every file at `<X>` (`https://github.com/eve-cyno/plugins/tree/<X>`) other than the `entries/<id>.json`
      files, `revoked.json` and `vendor/`: tools, workflows, `package.json`, `package-lock.json`, any `.npmrc`, schemas, docs. For
      `<Y>`: the compare status of `<T>` to `<Y>` is `ahead` or `identical`, and he reads every such change of
      `https://github.com/eve-cyno/plugins/compare/<T>...<Y>`.
   2. **The vendor check.** The worktree does not move: for `<Y>` it stays at `<T>`, the commit whose code the owner read last (the
      newest commit with a reading record, or `<A>`), and the commit under review is only read, as a tree written into a new empty folder
      `<tree>` outside every repository. The coordinator reads the desktop commit `<D>` that `<tree>/vendor/eve-cyno-host/MANIFEST.json`
      names (`desktop.commit`, 40 hex; read as data, nothing of `<tree>` runs), and runs in a shell in `<checkout>`. npm never
      runs in `<checkout>`: the first line is a subshell that enters the trusted worktree, and `npm ci` runs there:

      ```
      (cd ../eve-cyno-plugins-trusted && npm ci --ignore-scripts)    # for <X> only, once
      node ../eve-cyno-plugins-trusted/tools/base-tree.mjs --rev <X or Y> --out <tree> --repo <checkout>
      git -C <desktop checkout> fetch origin main
      node ../eve-cyno-plugins-trusted/tools/vendor-host.mjs --check --from <desktop checkout> --rev <D> --root <tree>
      ```

      and hands over the output of the last command. It first confirms that `<D>` is on desktop `main` (an ancestor of
      `refs/remotes/origin/main` of the desktop checkout, or that commit), and otherwise stops with `FAIL desktop <D> is not on
      desktop main` before it exports or builds anything: the make runs the desktop's own `npm ci` and build scripts at `<D>`,
      which only desktop `main` vouches for. Then it compares `<tree>`'s `vendor/eve-cyno-host` with a fresh make, file by file.
      `base-tree.mjs` and this check load no vendored module; no other tool runs from the worktree until the owner has read
      `vendor/`. For `<Y>`, a change to `tools/vendor-host.mjs`, `tools/base-tree.mjs`, `tools/lib/basetree.mjs` or `tools/lib/gitsafe.mjs`
      lands in a commit range with no `vendor/` change: the owner reads it in full and the worktree moves to it; only then does a
      `vendor/` change follow, checked by the moved worktree's tools. A range that holds both means no reading record.
   3. The owner reads `vendor/` against that output: the check passes (`<D>` is on desktop `main`, and no difference from a fresh
      make; ruling R5: being on desktop `main` is the acceptance, and at an approval a `RANGE VENDOR` with a `PASS` needs no vendor
      reading, step 5). Any doubt, or a failed check: no reading record (for `<X>`, the coordinator removes
      the worktree).
   4. He says in his chat with the coordinator that he has read it, and the coordinator records it with `<X>` ("Before every index and mirror
      approval", step 3). Until the first production run whose `sign` and `upload` succeeded, the newest such record names the
      trusted worktree's commit. For `<Y>`, the coordinator moves the worktree to `<Y>` only after that record is made ("Roles").
1. The environments exist with the settings above; the written confirmation in "One account" is filled in.
2. The token is switched (O2, done): `node ../eve-cyno-plugins-trusted/tools/check-envs.mjs --rev <main's head> --repo-dir
   <checkout>` passes, the probe table is filled in, and the empirical approve check is recorded with a refusal.
3. Nothing in the repository names the owner's login or user id: that `check-envs.mjs` run passes at `main`'s head.
4. The secrets and variables are set (O3, done; "Secrets and variables" has the commands to set them again).
5. **Pinned actions** (done 2026-11-18). Every `uses:` names the full 40-hex commit of a release tag, with the tag as a trailing
   comment, and the static rule C-WF2 fails on anything else (a tag, a short SHA, a placeholder, a missing tag comment, or one action
   pinned two ways). The pins, read anonymously from the public repositories (`git ls-remote https://github.com/actions/<name>
   'refs/tags/v*'`, a shallow fetch of the tag to confirm it names a commit, and the release list for the date and the prerelease
   flag), each the newest stable release that was at least two weeks old:

   | Action | Tag | Commit | Released |
   |---|---|---|---|
   | `actions/checkout` | `v7.0.1` | `3d3c42e5aac5ba805825da76410c181273ba90b1` | 2026-07-20 |
   | `actions/setup-node` | `v7.1.0` | `949feb2413d6458794dcd2491c4babbbce0c15c1` | 2026-10-08 |
   | `actions/upload-artifact` | `v7.0.2` | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` | 2026-10-07 |
   | `actions/download-artifact` | `v8.0.2` | `9000827ccba6bdab643e8b6fd33ac0654aef8333` | 2026-10-07 |

   A new pin is read the same way and changes every `uses:` line of that action in one commit; the owner reads it in the compare
   view like any other workflow change. C-WF13 pins the whole `upload` job of `publish.yml` and `resign.yml` in
   `tools/lib/wfrules.mjs`, so the same commit also changes: for a new `actions/checkout`, `actions/setup-node` or
   `actions/download-artifact` pin, `UPLOAD_ACTIONS` and the hashes in `UPLOAD_STEPS`; for any edit to the `upload` job or to a
   job's `env`, `UPLOAD_JOB`, `UPLOAD_STEPS` and `JOB_ENVS` as the edit needs; for a new Node version, `UPLOAD_NODE`. Otherwise
   `check-workflows.mjs` fails (`WORKFLOWS FAIL`), and no run can be approved.
6. **Vendor.** The vendored host is re-made from the current desktop `main` that holds the index scripts' new options, and
   `npm test` and `node tools/vendor-host.mjs --check --from <desktop checkout> --rev <that commit>` pass
   in the throwaway worktree that holds the change, never in `<checkout>` ("Roles") (the coordinator's gate on its own change, not a reading; the check fails on a desktop
   commit that is not on desktop `main`). The owner reads the new `vendor/` against the vendor check of step 0.2, run from the
   unmoved trusted worktree, in the order of step 0 (or of step 4 or 5 of "Before every index and mirror approval").
7. **Free tier.** The R2 free-tier table (storage, Class A, Class B headroom) in the infra repository's hosting runbook holds the
   owner's dashboard reading of 2026-11-19 (confirmed; billable usage $0.00 then). Storage beyond the free
   10 GB-month is accepted (owner, 2026-11-18); another paid product, Infrequent Access, a cache purge token or a monthly R2 bill
   above 1 USD goes to the owner first. The owner looks at the bucket's R2 metrics once a month.
8. **Q10, no empty head.** The first production head goes out with the first approved entry, never empty: any verified head shows the
   Marketplace to every product build.
9. **The schedule** of `resign.yml` on this public repository is approved (owner, 2026-11-18). If it is ever withdrawn, `resign.yml`
   keeps only `workflow_dispatch`, and the uptime alarm plus a monthly item of this runbook replace the schedule.

## First test publish (Phase 2 proof)

After step 0 of the owner steps (the trusted worktree), the coordinator dispatches `publish.yml` with `target: test` and
announces it. `build` uses the prefix `https://plugins.eve-cyno.dev/test/v1/`, `sign-test`
(no environment) signs with a throwaway key made in the run, and `upload` writes under `test/v1/` after the owner's `mirror`
approval (steps above). The app never reads `test/v1/`. Record from this run, in "Measurements" below: whether a run waiting for
approval holds the `index-sign` group, and how long a pending approval stays open.

Before any `target: test` dispatch, the coordinator runs `tools/verify-run.mjs` ("Publishing", step 4) for the newest production
run if it has not passed yet: a later run with an `upload` that was not skipped, a test run's included, makes verify-run fail
closed for it. The next production publish then goes on from the trusted worktree's commit with `A UNVERIFIED <A>` (the recovery
of "Before every index and mirror approval", step 2: a newer upload), and only a later production run can be verified and move
the trusted worktree.

The rollout is exempt (step 6 of "Once: the rollout of the plugins flow" in "What the owner still does"): there the newest
production run is `<A>`, run with the old workflows, and no verify-run can pass for it. Without `--first` verify-run stops with
`ERROR: ledger ... does not exist`, since no ledger exists yet; with `--first` it fails, at the latest at its ancestry check, since
the trusted HEAD `<M>` is not an ancestor of `<A>` (`<A>` is an ancestor of `<M>`). The coordinator dispatches the proof run
without it, and the next production publish goes on with `ROLLOUT <A> <T>` (the rollout bootstrap), not with `A UNVERIFIED`.

**The proof run after the one-approval change** (step 6 of the rollout in "What the owner still does", after steps 1 to 5 there:
the pull request merged, the trusted worktree moved to its merge commit, the token step done and `check-envs.mjs` passed): the
coordinator dispatches `gh workflow run publish.yml --repo
eve-cyno/plugins --ref main -f target=test`, and the owner approves `mirror`. The coordinator then reads in the `upload` log the
`SIGNED sign-test` line of `tools/publish/wait-sign.mjs` and the green `verify` job. This run proves, for "Measurements", that
`upload` downloads the `signature` artifact of `sign-test`, a job outside its `needs`, and that the jobs list names each job's
`run_attempt`.

## Publishing

1. Merge the entry pull requests locally on `main` and push them, one pull request at a time, only after `tools/auto-merge.mjs`
   (step 4b) printed `AUTO-MERGE ALLOWED` for that head, or `OWN PR: merge on the release word` and the owner has said to release or
   push it, or, for any other pull request, after the owner has said "merge" for its head commit ("Roles"), and merge only the commits the checks ran on. `<checkout>` is the coordinator's
   checkout where the merge happens, and the shell's folder; every `node` command runs the trusted worktree's copy
   (`node ../eve-cyno-plugins-trusted/tools/...`, "Roles"), never `<checkout>`'s. For pull request `<n>`:
   1. Read its head commit `<H>`: `gh pr view <n> --repo eve-cyno/plugins --json headRefOid --jq .headRefOid`.
   2. Find the newest `check.yml` run of `<H>`: `gh run list --repo eve-cyno/plugins --workflow check.yml --commit <H> --json
      databaseId,headSha,conclusion,createdAt`. Read the jobs, not the run's conclusion: `gh run view <id> --repo eve-cyno/plugins --json jobs --jq '.jobs[]|[.name,.conclusion]'`. The `checks` job
      must be `success`, and so must the `review` job. A green `review` job does not mean that no class was named: it passes on
      `NEEDS REVIEW <classes>` (check.mjs review exit 3) and fails only on an error or a refusal (`CHECKS FAILED`, a usage error).
      The job summary is the authoritative place for the classes: its last line is the verdict, and every `FLAG` line is listed
      above it. The run page also shows a `NEEDS REVIEW` notice annotation for the verdict and one warning per `FLAG` line, but
      GitHub keeps only about 10 warning annotations per step, so on a pull request with many `FLAG` lines some are dropped there
      (`gh run view <id> --repo eve-cyno/plugins --log` holds the same lines). The classes decide the reading before the merge as
      steps 4a and 4b say (4b recomputes them with the trusted `check.mjs review`); the job's colour says nothing about them. A red
      `review` job: no merge until the error is understood and a new run is green.
      Both jobs print `base <B>, head <M>` (`gh run view <id> --repo eve-cyno/plugins --log | grep -m2 'base '`): `<B>` is the
      `main` they checked against, `<M>` GitHub's merge commit of `<B>` and `<H>`. Both jobs run the pull request's own
      `tools/check.mjs` and workflow file, so their green means something only when step 4a says `SCOPE ENTRIES-ONLY`.
   3. Fetch the head: `git fetch origin pull/<n>/head`; `git rev-parse FETCH_HEAD` must be `<H>` (no commit was pushed after the run).
   4. `git rev-parse main` and `git rev-parse origin/main` must both be `<B>`. When `main` moved on (an earlier merge was pushed),
      the run checked another base: do not merge; close and reopen the pull request so `check.yml` runs on the current `main`, and
      start again at step 2.

      **4a, the scope, before the merge.** `node ../eve-cyno-plugins-trusted/tools/merge-scope.mjs --repo-dir <checkout> --base <B>
      --head <H> --merge-base` (what `<B>...<H>` shows; it reads git plumbing only and runs no code of the pull request). Its first
      line names the merge base `<MB>`. An own pull request ("Roles") goes on with step 4b and has no handoff here, unless it holds a
      third-party entry: then he reads that entry as below. For it and for any other pull request, the coordinator hands the
      owner the output and the link
      `https://github.com/eve-cyno/plugins/compare/<MB>...<H>`, both as full commit ids: it shows the pull request's change at
      `<H>` and nowhere else. The owner reads there, never in "Files changed", which shows whatever head the pull request has by
      the time he looks (a force-push after step 3 changes that, not `<H>`).
      - `SCOPE ENTRIES-ONLY` (exit 0): the pull request changes only regular files `entries/<id>.json` and `revoked.json`, so the
        jobs ran `<B>`'s own tools and workflow and their results stand. The owner reads the entries and revocations at the link
        and the jobs' summaries (review classes included).
      - The review class `first-party` on a pull request the project did not open: no merge. The checks cannot know the project's
        login, and the app shows a `firstParty` entry as signed by EVE-Cyno whatever its author reads; only this reading stops a
        third party's `firstParty` entry (`NEEDS REVIEW new first-party` is the verdict line) or a third party's change to one (the
        class is set on any change to an entry that is `firstParty` on either side: `NEEDS REVIEW identity first-party`).
      - The review class `wasm` (one `FLAG wasm C10` line per added version whose `plugin.json` sets `wasm: true`, naming its ways
        out or saying "no way out"): POLICY.md "Human review" holds every such version for a reading of that version, with or
        without a way out, and the owner says "merge" (for a version of an own pull request, the coordinator reads and the owner's
        word to release is enough: "First-party WebAssembly") only when all three rules below hold (plan dp4 W1, 3.2). The host cannot
        check R2 or R3; only this reading does.
        - **R2, the build source.** Every `.wasm` file in the archive is built from public source that the entry's `source`
          names, and that source holds the command that builds it. Build it from there (or read the build of a run that
          published it) and compare the SHA-256 of each built file with the archive's file of that name; a file nobody can
          rebuild, or a SHA-256 that differs: no merge. R2 covers the `.wasm` files only: a module held any other way (inlined
          in a script, under another file name) is R3's to find.
        - **R3, the byte source.** The plugin compiles only WebAssembly files inside its archive. Every `WebAssembly.compile`,
          `compileStreaming`, `instantiate`, `instantiateStreaming` and `new WebAssembly.Module` in its pages and Workers reads a
          file of its own archive (a `fetch` of a path of the plugin), never bytes from a network origin, a service, `ai`,
          `account`, the clipboard, a file the user picks, its storage, or text other players can write (ESI answers, mail and
          contract scopes included, chat logs, game logs). A module inlined in a script (a base64 or array literal handed to
          `WebAssembly`) is no archive file either: it escapes R2. Read the code with the ways out the FLAG line names in
          mind: once `wasm: true` is set, the host cannot tell fetched bytes from shipped ones. Anything that builds or loads
          WebAssembly from other bytes: no merge.
        - **R4, the dogma module.** C18 (refuse) fails an archive that holds the package `@eve-cyno/dogma-wasm` (its
          `MANIFEST.json`) when the entry is not first-party. C18 trusts the entry's `firstParty: true`, so `PASS C18` means
          nothing until the first-party reading above confirms that the project opened the pull request. Then the archive holds the
          package's `LICENSE` (PolyForm Strict 1.0.0, the desktop's, byte for byte) and `NOTICE` next to the module. A module
          that looks like it under another name (the same SHA-256 as the package's `dogma.wasm`, or its licence text) in an
          entry that is not first-party: no merge; C18 reads only the MANIFEST.json.
      - `SCOPE OWNER <names>` (exit 3): the jobs' green proves nothing. The owner reads every change at the link: the entries and
        revocations as above, and every other change (the lines marked `owner`: a tool, a workflow, `package.json` or
        `package-lock.json`, `entries/.gitattributes`, a deletion, a link or a mode change), each ticked off as below.
      - An `ERROR` or any other exit: no merge, and nothing to read. The pull request is rebased or fixed (two merge bases: rebase
        it on `main`), then start again at step 1.

      **What counts as read.** When step 5a says a path was in the compare view, it means git's answer (the path changed from
      `<MB>` to `<H>`), not that GitHub showed it. GitHub can show less than the change: it cuts the file list of a large
      compare, hides a diff behind "Load diff", collapses a file that a `.gitattributes` marks `linguist-generated`, and prints
      "Binary file not shown" for a binary file. None of those is a reading. So the owner ticks off each `owner` line of the
      output in the compare view: he finds that path in the list, opens its diff (every "Load diff" and every collapsed file),
      and reads all of it. A text file whose diff GitHub does not show he reads in full at
      `https://github.com/eve-cyno/plugins/blob/<H>/<path>`, with `<H>` as all 40 hex digits. A binary file, a path missing
      from the list, or an output that cuts its own list (`... more changes`) cannot be ticked off: no "merge"; the pull
      request is changed or split, then start again at step 1.

      Then he says "merge" with the full commit id of `<H>`, all 40 hex digits ("merge
      0123456789abcdef0123456789abcdef01234567"), or not. A "merge" without them, with fewer digits, or with other digits (he
      read another head) is no "merge" for this `<H>`: start again at step 1. A prefix is not enough: whoever makes both commits
      can make two with the same first 12 digits (48 bits, about 2^24 hashes), show the owner one and have the other merged. A
      "merge" counts only for the handoff it answers: every start again at step 1, for whatever reason and even with the same
      `<H>`, needs a new handoff of this step and a new "merge"; the coordinator never reuses an earlier one. No merge without
      his "merge". The "merge" with its digits is for a pull request that is not an own one. For a third-party entry in an own pull
      request ("Roles") the owner reads the entry, and its R2 and R3 when it is a `wasm` version, and says so in his own words; the
      coordinator records the `<H>` it handed over, and a new `<H>` that changes the entry needs a new reading.

      **4b, the verdict.** The coordinator runs, after steps 1 to 4 and before any handoff of step 4a:

      ```
      node ../eve-cyno-plugins-trusted/tools/auto-merge.mjs --pr <n> --repo-dir <checkout> --head <H> [--desktop-dir <desktop checkout>] [--wasm-comments]
      ```

      (`--desktop-dir` for a `vendor/` change, the vendor check; `--wasm-comments` when a version sets `wasm: true` and its
      `WASM-CHECK` comment is posted, "First-party WebAssembly" below; `--archive-cache <dir>` and `--mirror-url <prefix>|none` go
      to `check.mjs review` unchanged). Its first output line is `TRUSTED HEAD <T>`, and `<T>` must be the trusted worktree's
      HEAD: the coordinator compares it with `git -C ../eve-cyno-plugins-trusted rev-parse HEAD` (all 40 hex digits) and, when they
      differ, treats the run as an `ERROR` whatever its last line says. The tool itself refuses (`ERROR`) a `--repo-dir` that is
      the trusted worktree itself and a `<T>` that is not an ancestor of `main` in `<checkout>`. The guard is running the trusted
      worktree's path (`node ../eve-cyno-plugins-trusted/tools/auto-merge.mjs`, never `<checkout>`'s copy); the `TRUSTED HEAD`
      comparison catches a run of another checkout or another commit. It never merges, pushes, fetches or comments. It prints `AUTO-MERGE ALLOWED` only when all of these
      hold: the pull request is open, into `main`, at head `<H>`, from `eve-cyno/plugins`, and its author is the required reviewer
      of environment `index` (the project account, compared in memory, never printed); `FETCH_HEAD` is `<H>` and `main` is
      `origin/main` (`<B>`); the scope is `ENTRIES-ONLY`, or `VENDOR-ONLY` on `<B>` itself with no desktop downgrade and a passing
      vendor check of `<H>`'s tree; no entry is removed, every changed entry is `firstParty` at `<H>` and at the merge base (and
      the same at `<B>`), `revoked.json` is unchanged, the version rules pass, `source` and `provenance` are unchanged, and a
      first-party description keeps its disclaimer; the `checks` job of the newest check run succeeded on `<B>`, and the `review`
      job of that run succeeded (a red, skipped or missing `review` job is a reason in the verdict, `review job not green`); the review
      classes, recomputed by the trusted `check.mjs review` on the trees of `<B>` and `<H>`, are only `new`, `first-party`,
      `maintenance` (vendor-only) and `wasm` (with `--wasm-comments` and a `WASM-CHECK PASS` comment of the project account for
      each flagged version); and the owner's login and id are written nowhere in `<H>`. Its last line, and what the coordinator
      does:
      - `AUTO-MERGE ALLOWED <H> onto <B> (ENTRIES-ONLY|VENDOR-ONLY)` (exit 0): no handoff and no "merge"; the coordinator goes on
        with step 5 and step 5a exactly as written (the merge, its parents, the `pull/<n>/merge` tree, `merge-scope --read`, the
        identity check), and any failure there resets as written. A head that moves afterwards needs a new run of this tool.
      - `OWN PR: merge on the release word (checks green for <H> onto <B>...)` (exit 4): an own pull request ("Roles") that needs
        the owner's word: a review class such as `wasm`, `revoked`, `identity` or `lift`, a revocation, a changed `source` or
        `provenance`, or a change outside `entries/`. The `NOTE` lines above it name which. Once he has said to release or push it,
        in any words, the coordinator goes on with step 5 and step 5a exactly as written. The coordinator tells him what is in it
        and asks for no phrase and no hash. For a tool or workflow change the line adds `independent review recorded`; for a
        third-party entry it adds `after the owner has read the third-party entry <ids>` (step 4a); for a
        `wasm` version without a `WASM-CHECK PASS` comment it names the version whose R2 and R3 reading (the coordinator's, or the
        owner's for a third-party version) the coordinator records in a comment first.
      - `OWN PR: NOT READY <reason>; <reason>...` (exit 5): something failed: a job that is not green, a base that moved, a version
        rule, a removed entry, a dropped disclaimer, a failed vendor or wasm check, no `REVIEW PASS <H>` on record for a tool or
        workflow change, or a stale one, or `vendor/` changed together with a tool that the vendor check runs (step 5 of "Before every
        index and mirror approval": split it). The coordinator fixes the cause and starts again at step 1. The owner's word does not go past it.
      - `OWNER MERGE <reason>; <reason>...` (exit 3): the owner's path of step 4a, unchanged, with this line in the handoff: he
        reads and says "merge" with the 40 hex digits, or not. Every pull request of another account or from a fork ends here when the
        tool reaches a verdict, whatever it changes and however green it is; an own pull request ("Roles") never does.
      - `ERROR: <one line>` (exit 1) or a usage line (exit 2): no merge; the cause is fixed and the run starts again at step 1. An
        `ERROR` never turns into an owner merge by itself.
   5. Merge `<H>` with a merge commit (`git merge --no-ff <H>`), then confirm `git rev-parse HEAD^1` is `<B>` and
      `git rev-parse HEAD^2` is `<H>`. Then `git fetch origin pull/<n>/merge`: `git rev-parse FETCH_HEAD` must still be `<M>`, and
      `git rev-parse HEAD^{tree}` must equal `git rev-parse FETCH_HEAD^{tree}`: the merged files are the files the jobs checked.
      This check is never skipped. When GitHub serves another merge commit (`<M>` moved: a push to the pull request or to `main`),
      or the trees differ: `git reset --hard <B>`, do not push, and start again at step 1 (with a new "merge", step 4a; an own pull request needs a new run of step 4b, and the owner's word to release stands as long as the change is
      the one he was told about).

      **5a, the scope of the merge, before the push.** `node ../eve-cyno-plugins-trusted/tools/merge-scope.mjs --repo-dir
      <checkout> --base <B> --head HEAD --read <H>` (what the merge commit changes on `<B>`, its first parent). With `--read`, the
      tool first reads `HEAD`'s commit object: its parents must be exactly `<B>` and `<H>`, in that order (a fast-forward, a
      squash, an octopus or swapped parents is an `ERROR`). Then every
      path it marks `owner` must be the object `<H>` names there, and a path that `<H>` changed from `<MB>`, so the link of step 4a
      showed it; the tool compares git objects, not the printed names. It must print `SCOPE ENTRIES-ONLY` (exit 0), or, when step
      4a printed `SCOPE OWNER`, a `read <H>` line and `SCOPE OWNER` (exit 3). Anything else (`SCOPE OWNER` after an entries-only
      step 4a, `SCOPE UNREAD`, exit 4, for a path the owner did not read at `<H>`, an `ERROR`): `git reset --hard <B>`, do not push,
      and start again at step 1.

      Also before the push, the identity check on the merge result: `node ../eve-cyno-plugins-trusted/tools/check-envs.mjs --rev
      $(git rev-parse HEAD) --repo-dir <checkout>`. `scope` passes a commit message such as "thanks @login" or a version field
      (`changes`, `url`, `size`) that holds the owner's login or numeric id, but `check-envs.mjs` fails at every later approval,
      revocations included, on any such hit in the author, committer or message of a reachable commit or in a file at `<B>`;
      `main`'s history cannot be rewritten and a frozen version field cannot be edited. There is no identity-only mode: the tool
      runs in full and needs `gh` with the agents' token in its environment (it reads both environments) and the commit in
      `<checkout>`. Any `FAIL identity` line: `git reset --hard <B>`, do not push, and the author rewords or removes the text.
   6. Push `main` (`git push origin main`). The next pull request's run checked the old `main`, so step 4 sends it round again.
2. Before the dispatch, `git rev-parse origin/main` must be the merge commit of the last step 1.5. The coordinator dispatches
   `publish.yml` with `target: production` (`gh workflow run publish.yml --repo eve-cyno/plugins --ref main -f target=production`;
   `lift` empty unless a revocation is being lifted; `repair` false), and
   `gh run list --repo eve-cyno/plugins --workflow publish.yml --limit 1 --json databaseId,headSha` must name that commit. The
   coordinator announces the run id with the output of the steps of "Before every index and mirror approval"; a dispatch is not
   an approval, and the owner rejects any pending run nobody announced.
3. `build` checks against the live base and prints the head's bytes and SHA-256 in the summary. The owner approves once, after the
   steps above: `index` and `mirror` in one dialog (step 7 there). The `upload` log then shows `SIGNED sign` (`SIGNED sign-test`
   on a test run) before it uploads anything. The coordinator records the time from the tap to that line ("Measurements").
4. After the run, the coordinator runs, from the trusted worktree:

   ```
   node ../eve-cyno-plugins-trusted/tools/verify-run.mjs --run <id> --repo-dir <checkout> --ledger ~/.local/state/eve-cyno/plugins-verified.tsv [--first]
   ```

   (`--first` only while the ledger does not exist: it creates it; with a ledger it is refused.) It checks, all of them: the run is
   a `publish.yml` or `resign.yml` run of this repository on `main`, attempt 1, with `index` and `mirror` approved by the reviewer
   and `sign`, `upload` and `verify` succeeded; no run listed as created after it has an `upload` job that was not skipped (a test
   run counts too: then verify the next production run instead); the trusted worktree's HEAD is an ancestor of the run's commit
   `<B>`; the live head verifies with the pinned keys and its `generated` is at or after the run started; the live catalog is the
   one `<B>`'s tree builds; `tools/publish/verify-live.mjs` exits 0 with the same `generated` (it reads every archive of the live
   catalog, at most 50 requests per 10 s); and the ledger's newest line is older. Its result:
   - `VERIFIED run <id> commit <B> generated <iso> head-sha256 <hex>` (exit 0): it appended that line to the ledger, its words separated by TABs, and printed
     the move commands of "Roles" for `<B>` (with `npm ci --ignore-scripts` when `package-lock.json` changed), without running
     them. The coordinator moves the trusted worktree to `<B>` with them; `<B>` is the new `<A>`.
   - `FAIL: <reason>` or `ERROR: <reason>` (exit 1): the trusted worktree stays where it is and the ledger gets no line. The
     coordinator reads the reason against "When a run is red"; nothing is approved until it is understood.

**Screenshots in a publish** (a version's `screenshots`, entry format in CONTRIBUTING.md). They travel as archives do:
- `archives.json` lists every file the catalog names, archives and screenshots alike, one row `{name, sha256, size, url}` each:
  `archives/<sha256>.zip` or `shots/<sha256>.<png|webp>`. `upload` step 2 refuses a list that lacks a file the catalog names, holds one
  it does not name, has a row whose `name` is not the file's SHA-256 with the png, webp or zip extension, or names a file twice
  (`archives.json names a file twice`). One file may serve several versions or listings; it has one row. No workflow line changes.
- Step 5 takes each screenshot from the mirror when it is there (its SHA-256 is checked), else from the archive cache, else from its
  author's URL (`obtainFile` in `tools/lib/indexbuild.mjs`), as for archives, capped at 1 MiB (`SHOT_MAX_BYTES`). The build job
  has already checked the header: PNG or WebP, not animated, the declared width and height.
- Step 6 copies it create-only to `v1/shots/<sha256>.<png|webp>` with an immutable `Cache-Control`, before the catalog. The content type
  is `image/png` or `image/webp` by the name (`contentTypeOf` in `tools/lib/r2.mjs`).
- `verify-live.mjs` reads each screenshot over the prefix, with the archives, and `index-verify.mjs --archives` checks its SHA-256,
  size and header. A screenshot served without an immutable `Cache-Control`, or with another `Content-Type` than its image type, is a
  NOTE, not a failure.
- C19 (300 KiB per screenshot) is this repository's policy and runs on every version, merged ones too; the app's own cap is 1 MiB.

Every run has one commit (`github.sha`); `build` fails if that commit is no longer the head of `main`. **No run is ever re-run**, not
even its failed jobs: the first step of every job fails on any attempt but the first. Dispatch a new run.

`tools/publish/upload.mjs` refuses its test flags in a workflow run: with `GITHUB_ACTIONS` set to `true`, `--prefix`, `--key`,
`--archive-cache` or `--tree` ends it with `<flags>: for tests only, refused in GitHub Actions`, so an edited step cannot point the
upload at another prefix or key.

### First-party WebAssembly

For a pull request the project opened, whose review class `wasm` names a version of a `firstParty` entry, the coordinator checks R2
and R3 (step 4a) with a tool in place of the owner's reading (ruling R6). Every other `wasm` version, third-party ones above all,
keeps the owner's reading of step 4a.

1. The coordinator downloads the version's archive into a new empty folder and builds every `.wasm` file from the public `source`
   the entry names, at the version's tag, following that repository's README, in another new empty folder, under the memory and
   CPU cap; each built file at the same relative path as in the archive.
2. It runs, from the trusted worktree:

   ```
   node ../eve-cyno-plugins-trusted/tools/wasm-check.mjs --archive <zip> --built <dir> --entry <entries/id.json> --version <v> [--out <file.md>]
   ```

   The last line is the verdict, labelled with `<id>@<version>` (`<id>` is the entry's own, or the entry
   file's name without `.json` when the entry names no valid id):
   - `WASM-CHECK PASS <id>@<version> sha256 <sha>` (exit 0);
   - `WASM-CHECK FAIL <id>@<version>: <reasons>` (exit 1);
   - `NOT FIRST PARTY <id>@<version>: the owner reads R2 and R3` (exit 1): step 4a's reading, as written;
   - `ERROR: <id>@<version>: the --out file could not be written` or `ERROR: <id>@<version>: wasm-check failed` (exit 1).

   With `--out`, only the verdict line goes to stdout; the file holds the whole markdown.
3. It posts the output only as a file, with `gh pr comment <n> --repo eve-cyno/plugins --body-file <out>` (`<out>`: the `--out`
   file; whether the agents' token may comment is UNVERIFIED, "Measurements"), then runs step 4b with `--wasm-comments`. Only the
   last non-empty line of a comment counts. `tools/auto-merge.mjs` reads, per flagged version, the newest verdict line of the
   project account's comments that names that `<id>@<version>` (`WASM-CHECK PASS`, `WASM-CHECK FAIL`, `NOT FIRST PARTY` or
   `ERROR:`), and passes the class only when it is the `PASS` line with the version's archive SHA-256: a newer non-`PASS` verdict
   withdraws an older `PASS`. For an own pull request a `FAIL`, `NOT FIRST PARTY` or `ERROR:` line is `NOT READY`: the coordinator fixes the cause and runs the
   check again. With no verdict line at all, or without `--wasm-comments`, the verdict is the release word and names the version: the
   coordinator reads R2 and R3 as in step 4a and records the reading in a pull request comment before the merge.

What it does not prove (the tool's header has the full list): that `--built` came from the named source; the coordinator's own
build is the only provenance. R3 is a text heuristic that guards our own code against mistakes, not against an obfuscating or
hostile author. Its `with (` rule can FAIL on prose in a script; that stops the release until the cause is fixed. A Worker
created from a non-literal URL is listed as a note, not a FAIL, and that is acceptable only while the plugin CSP of the desktop
host sets no `worker-src`.

## Re-sign

- `resign.yml` runs every Monday at 06:17 UTC and can be dispatched. The schedule is an exception to the EVE-Cyno rule that workflows
  are manual-only, for `eve-cyno/plugins` only, approved by the owner on 2026-11-18. Its `check` job reads the live head and ends the run (green, no
  approval asked) unless the head is 30 days old or more, or fewer than 30 days remain before it expires. Otherwise `head` makes a new
  head with the same catalog and a new `generated` (60 days), and `sign` and `upload` need the owner's one approval of `index` and
  `mirror`, in one dialog, after the steps above; `upload` waits up to 30 minutes for `sign` (`wait-sign`). A dispatched re-sign is
  started by the coordinator (`gh workflow run resign.yml --repo eve-cyno/plugins --ref main`) and announced like a publish run;
  after it, step 4 of "Publishing" (`verify-run`) as for a publish.
- Until the first production publish the scheduled Monday run is red: there is no live head, and `check` refuses a missing head (HTTP 404)
  because a re-sign never makes a first publish or repairs. That is expected before the first publish. The code stays as it is: after a
  publish, a missing head must stay red. The first publish ends it.
- `resign.yml` never repairs: when the live head does not verify, `head` fails with a pointer to recovery R2.
- `resign.yml` never re-signs a catalog that is not `main`'s: `check` (every week, even when no re-sign is due), `head` and `upload`
  refuse with `MAIN DIVERGES` when the live catalog differs from the one `main` builds (a revocation on one side only, a listing, a
  version or an archive). A re-sign gives the head a new `generated`, so an older verified head replayed into the mirror would come
  back fresh and apps would drop the revocations it lacks. If `main` was not published yet, dispatch `publish.yml`; if it was, the
  live head is a replay: treat it as a security event before anything else.
- GitHub disables scheduled workflows in a public repository after 60 days without repository activity, and a re-sign makes no
  commit. The uptime alarm posts to Discord `#deploy-log` when fewer than 21 days remain (not re-checked, "Measurements"). Then
  the coordinator re-enables the workflow (`gh workflow enable resign.yml --repo eve-cyno/plugins`, Actions write) and dispatches
  it; the owner approves it as above.

## Revocation

1. A report arrives (Discord, in-game, or a finding of ours).
2. The owner, or a maintainer acting for him, opens a pull request `revoke <id> <versions>` with the entry in `revoked.json`; check C15
   reads it.
3. The owner says to release it, and the coordinator merges it locally at once, as in "Publishing" step 1 (the merged commits are the
   ones `check.yml` ran on; our own revocation is never auto-merged, its verdict is `OWN PR: merge on the release word`; one from
   another account keeps the "merge" of step 4a). The coordinator dispatches `publish.yml` (`target: production`) and announces it; the owner
   approves `index` and `mirror` once, in one dialog, after the steps above. Then "Publishing" step 4. The summary's
   "revocations added" line is a convenience. A bad first-party version is revoked, never only unlisted (POLICY.md).
4. Apps apply it at their next check (at most 4 hours) or next start; a revoked plugin is disabled at once with a notice and keeps its
   data. The archive stays in the mirror.

**Lifting.** A revocation leaves only through a pull request that deletes it (C15 flags `lift`) and a `publish.yml` run whose `lift`
input names it exactly, one `<id> <versions>` per line; `build` fails otherwise.

## Takedown

Removing an archive or a screenshot from the mirror (a legal notice, a leaked secret, a picture that shows personal data) is the owner's
decision and is separate from a revocation. A revocation alone does not remove the archive; a takedown alone does not disable
installed copies, so file both, in this order. Unlisting or revoking a version removes its screenshots from the catalog with it, but the
files stay in the mirror until step 2:

1. The revocation (or unlisting) pull request is merged and published FIRST (`publish.yml`, `target: production`, PUBLISHED), and the live
   catalog no longer names the archive's SHA-256 (or the screenshot's) in any version (versions with the same bytes share one archive or
   one screenshot).
2. Then the object `v1/archives/<sha256>.zip` is deleted from the bucket, and for each screenshot to remove, the object
   `v1/shots/<sha256>.<png|webp>`. No `publish.yml` run of a catalog that still names the archive or the screenshot
   runs in between: a publish re-takes every archive and screenshot its catalog names (the cache, else the mirror, else the author's URL,
   `obtainFile` in `tools/lib/indexbuild.mjs`) and its create-only upload (`If-None-Match: *`) succeeds on a deleted key, so the
   file comes back. Until such a catalog is replaced, `index-verify.mjs --live --archives` is red.

The remaining steps (record it, wait out the 4-hour edge cap or use the dashboard's Custom Purge by URL, re-read from two data centres:
success is a 404 whatever `cf-cache-status` says) are in the infrastructure runbook for plugin hosting.

## When a run is red

| Where | What it means | What to do |
|---|---|---|
| `Refuse a re-run` step | someone re-ran the run | nothing was built, signed or uploaded by this attempt; dispatch a new run. The re-run itself needs no recovery: `approved-base.mjs` and the repair base read the jobs of every attempt and judge attempt 1, and skip the run when it has no `index` approval and its attempt 1 did not sign. Only when they stop with an ERROR at that run (attempt 1 not readable from its jobs list, a later attempt's `sign` or `upload` shown as succeeded, or attempt 1 signed with no `index` approval listed) does the owner read each of its attempts on the run page, and the coordinator compare them with the ledger (`~/.local/state/eve-cyno/plugins-verified.tsv`: the runs `verify-run` passed), to find `<A>` (or, for a repair, the candidates, checked as in step 6 of "Before every index and mirror approval") by hand while that run is newer than `<A>` |
| `upload`, `NOT SIGNED <job> <conclusion\|none\|timeout\|error>` (step "Wait for the signature") | `sign` (or `sign-test`) did not succeed, or was still waiting when the wait ran out (45 minutes in `publish.yml`, 30 in `resign.yml`) | nothing was uploaded. **Never re-run**: dispatch a new run, and the owner approves it after the steps of "Before every index and mirror approval" |
| the run waits with only `index` approved | the owner's dialog approved `index` and left `mirror`: `sign` runs, `upload` stays pending and the run holds the `index-sign` group | the coordinator asks the owner, then cancels the run (`gh run cancel <id> --repo eve-cyno/plugins`); a new run follows |
| `index` still pending after `upload` ended | `upload` ended (`NOT SIGNED sign timeout`, or cancelled) while the `index` approval is still open | the owner rejects `index`: a late approval would sign a head that is never uploaded |
| `build` or `head` | a check failed, or the commit is no longer `main`'s head | read the summary; fix through a pull request; dispatch a new run |
| `sign` | the key, passphrase, head checks or signature verification failed | nothing left the job but the error; set the `index` secrets again with the command of "Secrets and variables" and check the head; dispatch a new run |
| `build` or `upload`, `LIVE UNVERIFIED: catalog/<sha256>.json: HTTP 404` | the head and signature verify, but the catalog they name is gone | recovery R2: the coordinator confirms with `node ../eve-cyno-plugins-trusted/vendor/eve-cyno-host/scripts/index-verify.mjs --live --archives` (not paced: it reads every archive without a pause), then the coordinator dispatches `publish.yml` with `repair: true` and the owner approves it after step 6 of "Before every index and mirror approval" |
| `build` or `upload`, `LIVE UNVERIFIED: index.json: more than <N> bytes` | the live head is served over its size cap, so it does not verify (the app refuses it) | recovery R2, as for the 404 row above |
| `build` or `upload`, `LIVE UNVERIFIED: catalog/<sha256>.json: more than <N> bytes` | the head and signature verify, but the catalog they name is served over its size cap | recovery R2, as for the 404 row above |
| `build` or `upload`, `LIVE UNVERIFIED: ... its size or SHA-256 is not the one the live head names` | the catalog the verified head names is served as another file (swapped at the edge or in R2) | a security event first (REPLAYED below: the owner finds the writer), then recovery R2 |
| `build` or `upload`, `NOT BROKEN` | head, signature and catalog verify, so there is nothing to repair | dispatch without `repair` |
| `build`, `upload` or the `check` and `head` jobs of `resign.yml`, "cannot be read" | a read of the live index or the mirror failed for another reason than a 404 or a size cap (a 429, a 503, a time-out): usually transient, waiting helps. A lasting 403 or a token that lost a permission does not clear by waiting: read the message, fix the permission or the edge rule, then dispatch again | nothing was written; dispatch again later |
| `build`, "cannot be read" of a lift file, the base, the new index or `entries/` (check C1) | a local file or tree read failed: not transient | waiting does not fix it; read the message, fix through a pull request or the worktree, then dispatch a new run |
| `upload`, "the index served over the prefix is not the head and signature in R2" | the edge serves another index than the bucket holds | edge lag lasts seconds: dispatch again. When it persists past about 10 minutes it is a security event: see REPLAYED below |
| `upload` (resign), "the live catalog" `<name>` "is not in R2, only in the edge cache" | a re-sign writes the head and signature only, and the catalog it names is not in the bucket | look into the deletion first; then dispatch `publish.yml` |
| `upload`, `swapped in R2` | an archive or catalog in the mirror has other bytes than the catalog names | a security event before any repair: the owner finds the writer (R2 audit) before anything else and deletes the object; a normal run then re-uploads it create-only |
| `upload`, a 412 | someone changed the live index during the run | stop; find out who wrote it (R2 audit, other runs) before anything else; then dispatch a new run |
| `upload`, other | see the R1 outcome in the job log and summary | below |
| `verify` | the live index does not read back as published | **never re-run**: the coordinator re-checks it locally with `node ../eve-cyno-plugins-trusted/tools/publish/verify-live.mjs --target <target> --in <new folder>` (paced to 50 requests per 10 s (the zone blocks above 100); for `--target test` the folder must hold the run's `test.pub`, from its test-key artifact); a confirmed failure goes to recovery R2. A `FAIL unreadable` (the live index could not be read at all, so the read says nothing about it) is not a confirmed failure: the coordinator re-checks later, and it never goes to recovery R2 on its own |

**Recovery R1** (inside `upload`). After a failed or unanswered PUT the job reads the live objects again and ends with a final re-read
and a verification of the pair. Its outcomes:

- **published:** the new pair verifies. The `upload` job succeeds, and the `verify` job then reads the live index back as the app reads it
  (`tools/publish/verify-live.mjs`: signature, head, catalog and every archive and screenshot, with the cache headers). A red `verify` is never re-run.
- **unchanged** (red): the old pair verifies, or, on a true first publish, both objects are still absent. Nothing was published;
  dispatch a new run. After a first publish this run's `sign` succeeded, so the next run is no first publish: dispatch a repair run
  (recovery R2).
- **FIRST-PUBLISH ORPHAN** (red): a new signature with no head yet. Apps read the missing head as unavailable. This run's `sign`
  succeeded, so the next run is no first publish: a repair run (recovery R2) overwrites the orphan.
- **TEST NOT PUBLISHED** (red, `target: test` only): the new test pair is not live. Dispatch a new test run.
- **REPLAYED** (red): a pair that verifies but is neither new nor old is live: someone else's verified head, possibly an older one.
  Treat it as a security event: no approval of anything until the owner has found out who wrote it; then recovery R2. A swapped catalog
  (in R2, or served by the edge) is a security event in the same way, before any repair.
- **HALF-PUBLISHED** (red), or a failed restore: the live pair does not verify. Recovery R2, or wait, as "When plugins is unusable" says.

## Recovery R2: repair

When the live index does not verify (its head, signature or the catalog the head names; one definition, `liveVerifies`, in both `build` and
`upload`), and the coordinator has confirmed it locally, the coordinator dispatches `publish.yml` with
`target: production` and `repair: true` and announces it. Its base comes only from verified heads: the `head`, `signature` and `catalog` artifacts of
`<A>` and of every later run whose `sign` succeeded after an approved `index` (in attempt 1: a re-run's later attempts never sign).
Any such run younger than 90 days that lacks one of
those artifacts (or has it expired) **stops the repair**, so a deleted artifact never drops a revocation silently. The unsigned live
head only raises the floor of `generated`. The one approval follows the steps above, step 6 included: the coordinator checks that
every ledger line younger than 90 days names a run among the candidates, and the owner checks the candidates against the
uptime Worker's Discord posts, as step 6 says (ruling R3). After the run, "Publishing" step 4. If the repair stops, or no candidate
verifies, the index stays as published until plugins works again ("When plugins is unusable").

**A dead end at 90 days.** `tools/approved-base.mjs` has no age limit, but the repair takes only runs younger than 90 days as
candidates (their artifacts' retention). So when the only runs with an approved `index` and a successful `sign` never had a
successful `upload` (a first publish that signed but did not go live: `unchanged` or `FIRST-PUBLISH ORPHAN` in recovery R1), and the
newest of them is 90 days old or more, the tool says `NOT A FIRST PUBLISH` (only a repair may follow) while a repair run stops with
`NO VERIFIED BASE` (no candidate). Neither a first publish nor a repair can then be approved: the index stays as published until plugins works again ("When plugins is unusable").
To stay out of it, dispatch the repair run while that run is younger than 90 days.

**Ruling on the edge read.** The decision to repair rests on the live index as the edge serves it, not on R2 alone. This is accepted: an
edge that serves a failing catalog with HTTP 200 breaks every app whatever R2 holds, and a repair writes a new content-addressed catalog
and a new pair. The floor of `generated` is R2's own head. The edge caches a catalog as immutable for one year and an archive for at
most 4 hours, so a swapped or deleted catalog stays visible until it is purged or replaced.

## When plugins is unusable

There is no fallback signer. The desktop repository's `sign.yml` has no `index` purpose (removed 2026-11-20) and `release-sign.sh`
refuses `index`, so the index key exists in CI only as the two `MINISIGN_INDEX_*` secrets of `eve-cyno/plugins`. If `eve-cyno/plugins` or
its Actions are unusable:

- The published index stays served as it is. Past its `expires`, Install and Update are off.
- No new head, listing or revocation is published until plugins works again.
- Where a stop message sends the owner to this section (a repair that stops, no verified candidate, a dead end at 90 days), the
  answer is: wait for plugins to work again, or fix the stop in this repository. Nothing bypasses it.

## Rotation (plan 4.4)

As in the desktop repository's `docs/release-checklist.md`, "Key compromise and rotation": the app pins a primary and a standby
index key, and a rotation is an app release that pins the new pair. In addition, for this repository: after
`rotate.sh promote index ...` the new primary goes into the `index` environment of `eve-cyno/plugins` with the command of
"Secrets and variables" (`--repo eve-cyno/plugins`), and the vendor pin moves to the desktop commit on desktop `main` with the new
`.pub` files (`node tools/vendor-host.mjs --check` passes in the throwaway worktree of that change, a gate on it; the owner reads the change
at the next approval, step 5 of "Before every index and mirror approval", step 4 for a first publish, with `vendor/` read against
the vendor check of "Owner steps before the first production publish", step 0.2, from the unmoved trusted worktree). Both index
keys lost is not fatal (checklist, "Keys lost, not leaked").

## What the owner still does

Everything else is the coordinator's, run with the trusted worktree's tools.

- **Per release:**
  - open `<A>`'s run page and the compare file list `<A>...<B>` from the approval message (step 5 of "Before every index and
    mirror approval", ruling R7);
  - approve `index` and `mirror` in one dialog on GitHub Mobile (step 7 there);
  - read the coordinator's summary of what a `RANGE OWNER` line names, and as much more at the link as he wants;
  - read the entries a `NOTE third-party entries in range` line names, and every revocation in the range, in the run summary
    and the pull request (step 5 there).
- **Per own pull request ("Roles"), of any kind:** say that it may be released or pushed, in any words. No phrase, no hash. When it
  holds a third-party entry, read that entry first and say so, in his own words too.
- **Per pull request of another account or a fork (`OWNER MERGE`):** read it at the compare link of
  "Publishing" step 4a and say "merge" with the 40 hex digits of its head, or not.
- **Per third-party WebAssembly version:** read R2 and R3 ("Publishing" step 4a).
- **Per repair run:** check the candidates against the uptime Worker's Discord posts (step 6 of "Before every index and mirror
  approval", ruling R3).

**Once: the rollout of the plugins flow** (history: written 2026-12-07, ended with the ledger's first line, 2026-12-09; the phrases in
it are no longer asked for), in this order; no step starts before the one above it has ended:

1. **Merge the plugins-flow pull request.** It changes tools and workflows, so `merge-scope` prints `SCOPE OWNER` ("Publishing",
   step 4a): the owner reads every change at the compare link and says "merge" with the 40 hex digits of its head, or not. The
   coordinator then merges, checks and pushes it ("Publishing", steps 1.5, 1.5a and 1.6). `<M>` is the merge commit.
2. **The owner reads `<M>` in full**, in the order of step 0 of "Owner steps before the first production publish" with `<M>` as
   `<Y>` (the compare view `<T>...<M>` from `<T>`, the unmoved trusted worktree's HEAD, then the vendor check from that
   worktree), and says "read in full <M>" (all 40 hex) to the coordinator, which records it.
3. **The coordinator moves the trusted worktree to `<M>`** with the commands of "Roles": `checkout -q --detach <M>`,
   `(cd ../eve-cyno-plugins-trusted && npm ci --ignore-scripts)`, `rev-parse HEAD` (must print `<M>`), `status --porcelain` (must
   print nothing), then `node ../eve-cyno-plugins-trusted/tools/check-workflows.mjs --dir ../eve-cyno-plugins-trusted`, which must
   print `WORKFLOWS PASS`.
4. **The token step.** One message from the coordinator, in the format of the owner-secrets rules. No secret value is in it and
   none is typed anywhere:

   > Open https://github.com/settings/personal-access-tokens and open the agents' token for `eve-cyno`. Under Repository
   > permissions, set Actions to "Read and write", then Save. Then approve the change at
   > https://github.com/organizations/eve-cyno/settings/personal-access-token-requests. Copy nothing. Say gotowe.

   The owner does it and says "gotowe". The change is permanent: Actions read and write stays on the token for good and is never
   toggled back.
5. **The coordinator checks the token:** `node ../eve-cyno-plugins-trusted/tools/check-envs.mjs --rev <M> --repo-dir <checkout>`,
   from the trusted worktree's copy in a shell in `<checkout>`, must print `C-ENV1 PASS`; the coordinator records the dispatch
   probe's answer in "Measurements" and the probe table of "The agents' token".
6. **The `target: test` proof run** of "First test publish": the coordinator dispatches it and announces it; the owner approves
   `mirror` after the steps of "Before every index and mirror approval", step 2 with the rollout bootstrap below.

**The rollout bootstrap.** After step 3 the trusted worktree's HEAD `<T>` is `<M>`, while `<A>`, the last production run, is an
older commit run with the old workflows. `<T>` is not an ancestor of `<A>`, so the recovery of step 2 of "Before every index and
mirror approval" refuses every run (`... is not an ancestor of it: no recovery`). For the runs from step 6 until the first
production run of the new workflows has been verified, step 2 runs `approved-base.mjs` once more with `--rollout <M>` (all 40 hex,
never with `--owner-agreed`):

```
node ../eve-cyno-plugins-trusted/tools/approved-base.mjs --run <run id> --repo-dir <checkout> --rollout <M>
```

It goes on from `<T>` only if all of these hold, and otherwise prints `NO APPROVAL` or `ERROR` with the reason: no ledger file
exists (`--ledger`, default `~/.local/state/eve-cyno/plugins-verified.tsv`); `--rollout` names `<T>` exactly; `<A>` is an
ancestor of `<T>` and not `<T>`; `<B>` is `<T>` or descends from it; and `<A>`'s run used the old workflow shape: in
`.github/workflows/<its workflow>` at `<A>`, read in `<checkout>` with the repository's YAML reader, job `upload` needs job
`sign` (a file that cannot be read or told apart: `ERROR`). It then prints `ROLLOUT <A> <T>`, `NO LEDGER <path>: checked, no
file there` (the ledger path it found absent), a line that `<T>` is the merge the owner read in full, still checks
`compare <A>...<B>` (`<A>` is an ancestor of `<T>` and `<T>` of `<B>`, so the two do not conflict) and reads the range from `<T>`: `<T>...<B>`. The approval message holds `<A>`'s run page, the compare view
`<T>...<B>` and one line that `<T>` is `<M>`, the merge the owner read in full (step 2 of this list). A flag that does not apply
(`<A>` is `<T>`, or no `<A>`) is refused too.

**P1.** P1 is the first production run after the rollout whose `index` approval, `sign` and `upload` all succeeded: the first run
that becomes `<A>` (approved-base counts a run as `<A>` only with all three). A production run that does not get there (the
`index` approval rejected, `sign` or `upload` failed) is not P1 and changes nothing: the old `<A>` stays, no ledger exists, and
`--rollout` still applies to the next run. The `target: test` run of step 6 skips `sign`, so it is never `<A>` and needs no
verify-run.

The bootstrap ends for good with P1: after it, verify-run with `--first` ("Publishing" step 4) checks it (`<T>` = `<M>` is an
ancestor of its commit), writes the ledger's first line and the worktree moves to its commit. From then on P1 is `<A>` and the
trusted HEAD, a ledger exists and `<A>` has the new shape, so `--rollout` is refused even if the ledger is lost.

**The rule after P1.** Once P1 has ended, the coordinator runs `verify-run.mjs --first` on P1 before any other dispatch, of either
workflow, `target: test` included: verify-run fails closed for a run when any later run of `publish.yml` or `resign.yml` has an
`upload` job that was not skipped, a test run's included, so any later dispatch with an upload makes P1 unverifiable for good.
The same holds for a run nobody dispatched: the `index` and `mirror` approvals of any `resign.yml` run, the weekly scheduled one
included, are held until P1 passes, since its upload would be newer than P1's and make P1's verify-run fail. A scheduled run that
starts after P1 normally finds P1's fresh head and skips `head` and `upload`; one whose `upload` job is not skipped already fails
P1's verify-run while it waits for its approval, so P1 is verified as soon as it ends. A verify-run `ERROR` (something could not
be read) is run again; nothing is dispatched or approved meanwhile.

**The limit.** If P1 (a run that became `<A>`, as defined above) never passes verify-run, stop. `--rollout` is refused: P1 is `<A>` now, so either `<A>` is `<T>`
(the bootstrap does not apply) or `<A>` is not an ancestor of `<T>`, and P1's workflow has the new shape in any case. When P1's
commit descends from `<M>` and is not `<M>`, the recovery of step 2 of "Before every index and mirror approval" stops even with
`--owner-agreed`: its read-only verify-run needs the ledger, and no ledger exists, which is a local error that no flag goes past.
When P1's commit is `<M>` itself, approved-base prints `A MATCHES TRUSTED HEAD` and does not stop the next run; this rule stops it
all the same. No flag goes past this; the owner decides, and a way out needs a change to the tools, reviewed and merged as
any tool change is. The ledger is written only by verify-run, never by hand, and nothing is approved against a `NO APPROVAL`.

## Change notes

- 2026-11-20, owner decision: the hand-kept list is replaced by the uptime Worker's Discord posts of live heads (infra `d4589af`).
  The owner says "read in full <40 hex>" in the coordinator's chat in place of writing `read in full` lines.
- 2026-12-07, plugins flow (rulings R1 to R11): the coordinator merges a pull request the project opened when `tools/auto-merge.mjs`
  prints `AUTO-MERGE ALLOWED` (every other pull request keeps the owner's "merge"); the coordinator dispatches `publish.yml` and
  `resign.yml` (the agents' token gains Actions write, the one-time token step of "What the owner still does"); the owner approves
  `index` and `mirror` once, in one dialog, after opening `<A>`'s run page and the compare file list (R7), and `upload` waits for
  `sign` (`tools/publish/wait-sign.mjs`); after a run, `tools/verify-run.mjs` and the ledger
  `~/.local/state/eve-cyno/plugins-verified.tsv` replace the Discord posts as the gate, and the coordinator moves the trusted
  worktree on `VERIFIED`; the Discord posts stay a notice, read only before a repair run (R3); first-party WebAssembly is checked
  by `tools/wasm-check.mjs` (R6); the workflow rules gain C-WF13 (the upload job pinned).
- 2026-12-07, rollout bootstrap: `approved-base.mjs --rollout <T>` goes on once from the merge of the plugins flow while no ledger
  exists and `<A>`'s run has the old workflow shape ("Once: the rollout of the plugins flow"); without it the recovery refuses
  every run after the trusted worktree moves to that merge.

- 2026-12-26, owner decision: no typed phrase and no hash for any own pull request. `tools/auto-merge.mjs` answers `OWN PR: merge on
  the release word` or `OWN PR: NOT READY` where it said `OWNER MERGE` for wasm entries, plugins with a revoked version, our own
  revocations and changes to tools, workflows, schemas and documents. A tool or workflow change needs a recorded independent review
  (`REVIEW PASS <H>`) in place of the owner's reading. The reading of a whole commit (first publish) is recorded from the owner's own
  words, and so is his yes to going on from a failed `<A>` (`--owner-agreed`), which was a typed phrase, and his reading of a
  third-party entry in an own pull request. For `RANGE OWNER` he gets a short summary and the link; the recorded review reads every
  line. Pull requests of other accounts and forks and the approvals of `index` and `mirror` are unchanged.

## Known residuals

Found in review, accepted, and named here so nobody counts on more than the tools give:

- A revocation lift with `"versions": "*"` publishes a version that was added later with only a `FLAG lift` in publish mode; the pull
  request review flagged it when the version was added.
- SemVer case: `1.0.0-RC.1` and `1.0.0-rc.1` are two versions of one id and may collide on a case-insensitive filesystem (the
  installer's folder keys). Carried to the desktop.
- An edge that redirects (or refuses) only some requests can answer verify-run's second read (the probe) with a 2xx, 5xx or 429, so
  a live read refused as "not reachable" can still be classed as transient (`unreadable`) and the recovery goes on without the owner's decision.
- The parent check does not bind who authored `<H>`; step 1.5 (`git merge --no-ff <H>`) covers it.
- A file without a final newline gets `\n` added by `yamlsub`: a false refusal only.
- A write-access re-run of a run of this repository started by another event, with a successful `sign` in attempt 2, is an `ERROR` in
  `tools/approved-base.mjs` and blocks reviews until the owner deletes that run. It fails closed: availability only.
- `tools/vendor-host.mjs` accepts any ancestor of desktop `main`, so a re-vendor from a commit before 2026-11-20 would restore the
  retired index pins; the owner's `vendor/` reading (step 0.3) is the check.
- The uptime Worker's Discord posts record live heads only (owner decision 2026-11-20, replacing the owner's hand-kept list; infra
  `d4589af`), and since 2026-12-07 they gate repair runs only. A run whose `sign` succeeded but whose `upload` failed never reaches
  them or the ledger, so for those runs the GitHub run page is the only record, and the agents' token (Actions write) can delete
  runs. The reading records are the coordinator's, from the owner's chat message, not the channel's. Neither the channel nor
  the ledger records approvals: who approved is read on GitHub.
- The ledger `~/.local/state/eve-cyno/plugins-verified.tsv` is on the workstation and agent-writable; the Discord channel was
  outside the agents' reach. A replay of an older verified head between releases is seen only at the next `verify-run` or the next
  approval (step 3 of "Before every index and mirror approval").
- A first-party plugin's content enters the index with no human reading before release: auto-merge checks scope, identity and
  checks, not what the plugin does. A bad first-party version is revoked (POLICY.md).
- A lying or prompt-injected coordinator can merge, dispatch, move the trusted worktree or edit the ledger, as it could push over
  SSH before ("One account"); only the owner's own reading on GitHub (`<A>`'s run page, the compare file list) and
  his phone approval are barriers.
- `REVIEW PASS <H>` is a comment of the project account, which the coordinator writes too: `tools/auto-merge.mjs` proves that it exists
  for that head, not that the reviewer was independent. The summary for `RANGE OWNER` is agent text as well, and since
  2026-12-26 the owner need not read every line there, so a tool change that nobody but agents has read can reach `index` and
  `mirror`. What he can check himself is the compare file list against the summary.
- `tools/wasm-check.mjs` is a text heuristic: an obfuscated load can pass it ("First-party WebAssembly").
- With one approval for both environments the owner cannot stop between `sign` and `upload`; `upload` runs only after `SIGNED`,
  and `upload.mjs` verifies the signature with the pinned key.
- New powers of the agents' token (Actions write): deleting runs, logs and artifacts (it makes `<A>` older, which fails closed,
  or blocks a repair), cancelling runs and disabling workflows (a disabled `resign.yml` lets the head age until the uptime
  alarm). Availability only: it gives no deployment approval and no environment change.
- Any edit of the `sign` job, an action pin bump included, needs its new pin in `SIGN_STEPS` in `tools/lib/wfrules.mjs` in the same
  commit; the error prints the new hash.
- `tools/lib/repairbase.mjs` filters runs with `notOnMain` only, so an own-repo run of another event (a push, say) with approved
  `index`, `sign` and `upload` can be recovery R2's `<A>`, while `approved-base` never makes it `<A>`. It needs an owner approval
  that step 2's `ERROR` forbids; low impact.
- C-WF1 treats ` #` inside a `run:` block as a comment; its backstop is its parsed `on:` check (`tools/lib/wfrules.mjs`, the triggers rule). C-WF11 reads the parsed run text, so a shell comment in a workflow run block that names a reviewer is refused by C-WF11.
- C-WF11 finds a user id or login literal only in the direct forms: a `.login`, a `.id`, an actor or a user id key compared by `==` or `!=` with a quoted or numeric literal, or given one. A literal reached through a function (contains, startsWith, format, fromJSON), parentheses, a bracket or a spaced dot, `<` or `>`, an env or output value, or a shell variable such as `$GITHUB_ACTOR` is not matched. C-ENV1 backstops the reviewer's own login and id written whole in any of these spellings. A split, partial or re-encoded literal (a range, hex) and other users' logins are left to the diff review.
- Very large inputs (a 1 MB unclosed quote or a 1 MB run of spaces) take minutes in the line-based parsers (`tools/lib/yamlsub.mjs` `/ +$/`,
  C-WF11 `WHO_RE` `[\w$.?]*\.login`). They fail closed. Do not feed multi-hundred-kilobyte workflow files.

## Measurements

Recorded once, on real runs; until then they are open.

| What | How | Result |
|---|---|---|
| Does a run waiting for approval hold the `index-sign` group? | a `target: test` run waiting at `mirror`, then a second dispatch | not measured yet |
| How long does a pending approval stay open? | the same run, within the 35-day run cap | at least 57 minutes: run 44491400412 waited at `mirror` from 08:54Z (`sign-test` done) to the owner's approval at 09:51Z on 2026-11-19, still open; the upper bound is not measured |
| Probe answers of both tokens | `tools/check-envs.mjs` after the token swap | see "The agents' token" |
| Does `GET .../actions/runs/<id>/approvals` list the approvals of every attempt of a re-run, or of the latest attempt only? | on the first `target: test` dispatch: after its `mirror` approval and its end, the owner re-runs it once, the only exception to "No run is ever re-run" (every job fails at its first step, so nothing is built, signed or uploaded), and the coordinator reads its approvals list and its `jobs?filter=all` | the latest attempt only (2026-11-19): run 44491400412 had `mirror` approved by the owner in attempt 1; after the owner's one re-run, `GET .../approvals` returned an empty list, `jobs?filter=all` showed attempt 2's `build` failed at its first step (`Refuse a re-run`) and every other attempt-2 job skipped, and no approval was requested. The tools' assumption holds |
| Does GitHub Mobile offer `index` and `mirror` in one dialog (multi-select), and how many taps is one approval? | the first production run after the rollout (plan 2.4); the owner reports, the coordinator records | UNVERIFIED |
| Time from the owner's tap to `SIGNED sign` in the `upload` log | the coordinator reads the approval time and the `upload` log line of each run | UNVERIFIED |
| Does `upload` download the `signature` artifact of `sign`, another job of the same run? | the proof run of "First test publish" (`SIGNED sign-test`, then a green `verify`) | UNVERIFIED |
| The 422 message of the dispatch probe | `tools/check-envs.mjs` after the token step | UNVERIFIED |
| May the agents' token comment on a pull request (`gh pr comment`, "First-party WebAssembly")? | the first `WASM-CHECK` comment | UNVERIFIED |
| The uptime alarm's expiry threshold ("Re-sign": 21 days) | read `infra/monitor/uptime-worker.js` in `eve-cyno/infra` | UNVERIFIED: the 21 days come from an earlier reading and were not re-checked |
| `verify-live`'s head checks on the real edge: `Cache-Control: no-cache` on the head and signature, and `generated` not ahead of the `Date` header by more than 5 minutes | the first `verify` job and `verify-run` after the rollout | UNVERIFIED |
| Can `gh api` read a job's log (`actions/jobs/<id>/logs`, a redirect)? | `gh api` on one job of a run | measured (`ed17532`): it follows the redirect but needs `--allow-escape-sequences`; without it gh exits 1 with "the response contains terminal escape sequences". Run 47815653364, gh 2.106.0 |
