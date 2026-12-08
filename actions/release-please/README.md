# release-please

Cuts releases with [release-please][release-please] from the configuration
every repository shares.

## Usage

```yaml
name: Release Please

on:
  push:
    branches: [main]

permissions: {}

jobs:
  release-please:
    name: Release Please
    runs-on: ubuntu-latest
    timeout-minutes: 10
    environment: github-app-releaser
    permissions:
      contents: write
      pull-requests: write
      id-token: write
    steps:
      - uses: actions/checkout@<full-sha>
        with:
          persist-credentials: false
      - name: Google Cloud auth
        uses: google-github-actions/auth@<full-sha>
        with:
          project_id: ${{ vars.RELEASER_PROJECT_ID }}
          workload_identity_provider: ${{ vars.RELEASER_WORKLOAD_IDENTITY_PROVIDER }}
      - name: Releaser key
        id: releaser_key
        uses: google-github-actions/get-secretmanager-secrets@<full-sha>
        with:
          secrets: |-
            private_key:${{ vars.RELEASER_PRIVATE_KEY_SECRET }}
      - name: Releaser token
        id: releaser
        uses: actions/create-github-app-token@<full-sha>
        with:
          client-id: ${{ vars.RELEASER_APP_CLIENT_ID }}
          private-key: ${{ steps.releaser_key.outputs.private_key }}
          permission-contents: write
          permission-pull-requests: write
          permission-issues: write
      - uses: TrogonStack/github-actions/actions/release-please@<full-sha>
        with:
          token: ${{ steps.releaser.outputs.token }}
```

The token must be a GitHub App installation token from the TrogonStack Releaser
GitHub App. The action fails before releasing when it gets anything else:

- A personal access token, OAuth token, or GitHub App user token acts as a
  person, so releases would depend on one account and be attributed to it.
- `github.token` is an installation token too, but a tag pushed with it does
  not trigger the workflows that react to a release.

Commits made with the App token are attributed to the App and signed by GitHub,
so release commits need no `Signed-off-by` trailer. The `github-app-releaser` environment and
its `RELEASER_*` variables are managed per repository in Terraform.

## Configuration

The action validates configuration from the checkout before release-please
fetches it from the branch over the API. Check out the repository before using
the action. Each configuration response consumed by release-please must match
the validated checkout; a changed configuration stops the run. The configuration
and manifest paths are fixed:

```
.github/release-please-config.json
.github/release-please-manifest.json
```

Those paths are not inputs. One location for every repository is the reason
this action exists; a knob invites back the drift it was built to remove.

Use this configuration as a starting point. Adapt `packages`, the release type,
changelog sections and plugins to the repository:

```json
{
  "$schema": "https://raw.githubusercontent.com/googleapis/release-please/main/schemas/config.json",
  "release-type": "simple",
  "bump-minor-pre-major": true,
  "bump-patch-for-minor-pre-major": false,
  "include-component-in-tag": true,
  "include-v-in-tag": true,
  "tag-separator": "@",
  "separate-pull-requests": true,
  "changelog-sections": [
    { "type": "feat", "section": "Features", "hidden": false },
    { "type": "fix", "section": "Bug Fixes", "hidden": false }
  ],
  "packages": {
    ".": { "component": "your-component", "initial-version": "0.0.1" }
  },
  "label": "release:pending",
  "release-label": "release:tagged",
  "plugins": [{ "type": "sentence-case" }],
  "draft": false,
  "draft-pull-request": false,
  "prerelease": false
}
```

`label` and `release-label` are optional, because the action supplies them.
They are shown so the file says what release-please will use.

The matching manifest starts every package at the sentinel:

```json
{ ".": "0.0.0" }
```

`0.0.0` means "never released" to release-please, which is what makes it honour
`initial-version`. Any other starting value is read as a real previous release
and gets bumped instead, so the first tag skips the version you asked for.

### Validation policy

The action validates these release settings for every package. They must
resolve to `false`:

- `bump-patch-for-minor-pre-major`
- `draft`
- `draft-pull-request`
- `prerelease`

`bump-minor-pre-major` and `include-v-in-tag` must resolve to `true` for every
package.

Together these settings give every repository the same versioning while it is
below 1.0.0: a fix bumps the patch version, and a feature or a breaking change
bumps the minor version. Moving to 1.0.0 is a deliberate `Release-As` decision,
never a side effect of a breaking change.

Package overrides take precedence over top-level settings. Validation checks
each package's effective value, so an override can satisfy the policy even
when the top-level value differs. Omitted settings use release-please's native
defaults: `false` for every setting above except `include-v-in-tag`, which
defaults to `true`. Because `bump-minor-pre-major` defaults to `false`, it must
be set explicitly.
Explicit values must be booleans; `null` and strings are rejected. `signoff`
must not be set, because the GitHub App already signs and attributes release
commits.

### Tag format

Every release is tagged `<component>@v<version>`, as set out in the
[Release tag format ADR][tag-adr]. Each package must resolve, with a package
value replacing a top-level one and release-please's defaults filling the gaps,
to `include-component-in-tag: true`, `include-v-in-tag: true`,
`tag-separator: "@"` and a non-empty `component` set on the package. The
release-please default separator is `-`, so `tag-separator` must be set.

Go modules (`release-type: go`) are the exception, because Go resolves a
version from the tag:

- A module at path `.` resolves to `include-component-in-tag: false` and
  `include-v-in-tag: true`, tagged `v<version>`.
- A module in a subdirectory resolves to `include-component-in-tag: true`,
  `include-v-in-tag: true`, `tag-separator: "/"` and a `component` equal to its
  path, tagged `<path>/v<version>`.
- Go drops a trailing major version directory (`v2` and up) from the tag
  prefix, so the rules apply to the path without it. A module in `v2` is
  tagged like one at `.`, as `v2.0.0`, and one in `sub/v2` has `component`
  `sub` and is tagged `sub/v2.0.0`. `sub/v1` and `subv2` are not stripped.
- A `go` package in a subdirectory without its own `go.mod`, such as a binary
  under `cmd/` built from the root module, is not a module. Go never resolves
  it by tag, so it follows the shared `<component>@v<version>` format. A
  directory missing from the checkout, as in a sparse one, is treated as a
  module.

The action reports every package that does not match, with what it resolves to
and the settings to add.

#### Legacy `v<version>` tag

A repository whose consumers already resolve releases by a bare `v<version>`
tag would break if the tag changed shape. Examples are a GitHub Action used as
`uses: owner/repo@v1`, or an install script or Homebrew formula that builds
URLs from `v<version>`. It can keep that tag by setting the `legacy-v-tag`
input to `true` (default `false`), as set out in the
[Release tag format ADR][tag-adr] (see also the [ADR directory][tag-adr-dir]).

- With the input on, a package resolving to `include-component-in-tag: false`
  and `include-v-in-tag: true` is accepted and tagged `v<version>`.
- Any other package must still match the standard or Go rules above, and a Go
  module in a subdirectory keeps its `<path>/v<version>` tag.
- The input is rejected when the configuration has more than one package,
  because bare tags from two packages collide.

Other boolean settings are checked for their types, without forcing a shared
value. Settings such as `release-type`
and plugins remain repository-specific. `versioning` must be a string when
provided, and its effective value must not be `always-bump-patch`, which would
override the required feature-bump behavior.

Release pull requests are labeled `release:pending` while they wait and
`release:tagged` once released. `label` and `release-label` may be left out, and
the action then gives release-please those values in the configuration it
reads. When set, each must be exactly that string: a different value, or a
comma-separated list, is rejected. Release-please ignores both settings inside
`packages`, so they are not checked there. The labels must exist in the
repository, which Terraform manages.

The action never edits pull requests. Release-please finds an open release
pull request by `release:pending`, so one that still carries the older
`autorelease: pending` label is not recognized after the switch. Close it and
release-please opens a fresh one. Past releases keep `autorelease: tagged`,
which release-please never searches for.

Every package must set `initial-version`, or the configuration must set one at
the top level, because without it release-please chooses the first version on
its own. There is no opt-out. Checkout validation, the shared field policy and
the `signoff` ban apply alongside it.

## Outputs

`releases_created`, `paths_released`, `prs_created` and `prs` are the ones a
monorepo reads. `release_created`, `tag_name`, `sha`, `major`, `minor`,
`patch`, `html_url` and `upload_url` are set only when the repository releases
a single package.

Release-please also sets per path outputs named after the path itself. A
composite action cannot forward a name it does not know in advance, so a
monorepo that needs them should read the `paths_released` array instead.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `token` | required | GitHub App installation token that opens the release pull request and pushes the tag. |

[release-please]: https://github.com/googleapis/release-please
[tag-adr]: https://github.com/straw-hat-team/adr/blob/main/src/adrs/6193134117/README.md
[tag-adr-dir]: https://github.com/straw-hat-team/adr/tree/main/src/adrs/6193134117
