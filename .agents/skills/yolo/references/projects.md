# Optional GitHub Projects

Use this guide when the target requests Project setup or its adoption record has
`projects`. Read the active **Issue management → Optional GitHub Projects
overview** contract first. A publication must declare
`projects: "github-projects-v1"`; installation cannot enable it on an older pin.

## Supported setup

First support is `personal-owner-v1`: maintainer-started L1, one private open
user-owned Project, using that owner's existing personal GitHub session. The
owner must be a recognized target maintainer. Organization ownership, delegated
collaborators, Apps, hosted controllers and workers remain unsupported. Do not
fall back to another identity, token or Project. Keep credentials in the host's
existing GitHub credential store, outside the repository and workers.

During init, offer this only as an optional overview. During upgrade, preserve
any existing binding and its acceptance; explicitly review unsupported changes.
An accepted setup needs the intended owner, privacy, repository, reuse/create
scope and setup authority. Inventory existing Projects before creating one; a
title is not identity. Verify the selected session and repository through
`gh api --hostname github.com user` and `gh api --hostname github.com repos/OWNER/REPO`.
Use `gh project list --owner OWNER --format json` and
`gh project view NUMBER --owner OWNER --format json` to inspect candidates;
account for pagination/limits rather than treating a default listing as complete.
Check native IDs, owner, privacy and openness before adding repository items.

Record the observed binding in adoption using [the encoding](records.md#project-setting).
Do not put a proposed or guessed Project ID into an active binding. Project
creation has no assumed idempotency key: if its response is lost, reconcile the
actual owner's objects before considering another creation. A title match alone
cannot prove that an interrupted creation succeeded.

The selected credential needs native Project access in addition to repository
access. GitHub documents `read:project` for GraphQL reads and `project` for
writes in [its API guide](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects).
Report a missing scope and prepare setup first; do not refresh scopes, enroll a
credential or broaden access merely because setup was requested. Follow the
target's consent rules for the actual permission change. Never request a token
in chat or put one in arguments, committed settings or issues.

## Views and initial backfill

Use tables with native issue state, labels, assignee, parent issue and sub-issue
progress. Suggested saved views are Now (open active work), Ready (open queued
work), Waiting/deferred (retain the distinct labels/reasons), and the selected
story and its native children. Verify the actual saved filters and native
relationships; the checker below does not inspect view definitions. Keep the
target's existing plan as the ordering home. Native PR/issue links remain in
GitHub; merged source alone is not delivered work.

Do not maintain a second editable execution Status or priority field. Board
columns cannot directly group labels; a future derived Status needs a separately
owned one-way reconciliation design. Disable conflicting default workflows,
including any Project-driven issue closure or dispatch behavior. Native issue
edits made through a Project are reconciled as ordinary issue changes.

Explicitly add existing admitted work and the chosen story/children, including
closed children needed to show progress. Auto-add is optional and does not
backfill existing items. Project drafts enter normal issue intake before any
admission; a draft card cannot become executable work by its position.

## Membership writes and recovery

Use ordinary `gh` under the current setup/work grant. Before an add, record its
intent in the existing outcome/status: exact Project node ID, repository ID,
issue node ID/URL and the authorized membership change. Read current membership
first, including archived items. The read-only checker returns target issue/item
IDs; native inventories must explicitly include archived states and traverse
all pages. GitHub's GraphQL `items` defaults to unarchived items; use
`archivedStates: [ARCHIVED, NOT_ARCHIVED]` for a full inventory.

For a missing item, the native CLI operation is:

```sh
gh project item-add NUMBER --owner OWNER --url https://github.com/OWNER/REPO/issues/ISSUE --format json
```

Require its Project/issue/item readback before recording success. If the response
is lost, read the same binding again before retrying. GitHub documents that
`addProjectV2ItemById` returns the existing item ID when it is already present;
an exact add of that same Project/content may be retried only while the original
intent and authority still apply. Do not generalize that property to creation,
delete, archive/unarchive, field edits or a different Project. An archived item
is a visible gap, not permission to unarchive or add a duplicate. Reconcile such
changes explicitly under current authority. Stop on revoked access, wrong
identity, changed binding, ambiguous response or a newer contrary instruction;
retain the unresolved intent in its issue rather than replaying blindly.

## Check and daily work

With the matching publication's executable outside the skill inventory:

```text
yolo-check projects check /path/to/target
yolo-check projects check /path/to/target --offline
```

This command is read-only. It verifies the bound pin/full bundle, selected owner,
repository and private open Project identities; inventories current open
`yolo:work` issues and all Project items; and reports missing or archived current
work. It omits unrelated repository content. Bounds are 1 MiB per response,
100 per page, 1,000 issues/items, and a 30-second observation. Exceeding bounds,
redacted items, invalid pages or observed identity changes are unavailable,
never a truncated success. Native observations are advisory snapshots, not an
atomic transaction or proof of write permissions.

Diagnostics omit raw native responses and credentials. For
`project_native_read_unavailable`, inspect the same selected account's read-only
native error to distinguish missing scope, revoked access or invalid responses.
`private_project_identity` means an observed node failed the bound type,
owner/privacy/open/identity checks. Neither permits auth changes or repairs.

JSON states: `disabled`, `ready_for_review`, `gaps`, `unavailable`, `unsupported`,
`conflicting`, `unverified`. Exit 0 means disabled or ready for semantic review;
1 means a Project feature gap; 2 means invalid invocation/target. Ordinary target
checks expose this separately as `projects` with `core_blocking: false`; they do
not turn optional Project access failures into core findings. `--offline` and
structure checks perform no native observation. No configuration leaves older
ordinary check output unchanged.

For check/status, report the observed gap and leave repairs proposed. During
request/work, reconcile issue admission, labels, blockers and plan ordering first;
then maintain membership when authorized and verify readback. Review native
views/hierarchy separately. A missing Project can pause its metadata writes while
otherwise authorized work continues from issues and pushed Git. No Project
field grants Run/Pause, dispatch, completion or permission. `help <activity>` may
explain this option; bare help retains its normal no-inspection behavior.
