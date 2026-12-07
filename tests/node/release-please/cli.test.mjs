import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const entry = path.resolve(import.meta.dirname, "../../../actions/release-please/lib/main.mjs");

function config(overrides = {}) {
  return {
    "initial-version": "0.0.1",
    "bump-minor-pre-major": true,
    "tag-separator": "@",
    packages: { ".": { component: "root" } },
    ...overrides,
  };
}

// Shaped like the tokens GitHub issues, never real ones.
const APP_TOKEN = `ghs_${"a".repeat(36)}`;
const WORKFLOW_TOKEN = `ghs_${"w".repeat(36)}`;

function run(t, contents, script = entry, tokens = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "release-please-cli-"));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  if (contents !== undefined) {
    fs.mkdirSync(path.join(workspace, ".github"));
    fs.writeFileSync(path.join(workspace, ".github/release-please-config.json"), JSON.stringify(contents));
  }
  const result = spawnSync(process.execPath, [script], {
    env: {
      ...process.env,
      GITHUB_WORKSPACE: workspace,
      INPUT_TOKEN: APP_TOKEN,
      WORKFLOW_TOKEN,
      ...tokens,
    },
    encoding: "utf8",
  });
  assert.equal(result.error, undefined);
  return result;
}

function rejected(result, pattern) {
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /^::error::/);
  assert.match(result.stdout, pattern);
  assert.equal(result.stderr, "");
}

test("CLI rejects any signoff", (t) => {
  for (const value of ["SHT Bot", "", null, false]) {
    rejected(run(t, config({ signoff: value })), /signoff/);
  }
});

test("CLI accepts only a GitHub App installation token other than github.token", (t) => {
  const cases = [
    [`ghp_${"p".repeat(36)}`, /classic personal access token/],
    [`github_pat_${"p".repeat(60)}`, /fine-grained personal access token/],
    [`gho_${"o".repeat(36)}`, /OAuth user token/],
    [`ghu_${"u".repeat(36)}`, /GitHub App user token/],
    [WORKFLOW_TOKEN, /github\.token/],
    ["not-a-token", /not a GitHub App installation token/],
    ["", /empty/],
  ];
  for (const [token, pattern] of cases) {
    const result = run(t, config(), entry, { INPUT_TOKEN: token });
    rejected(result, pattern);
    if (token) assert.ok(!result.stdout.includes(token), "the token must never be printed");
  }
  assert.equal(run(t, config()).status, 0);
});

test("CLI rejects forbidden root and package policy flags", (t) => {
  for (const flag of ["bump-patch-for-minor-pre-major", "draft", "draft-pull-request", "prerelease"]) {
    rejected(run(t, config({ [flag]: true })), new RegExp(flag));
    rejected(run(t, config({ packages: { ".": { component: "root", [flag]: true } } })), new RegExp(flag));
  }
  for (const flag of ["bump-minor-pre-major", "include-v-in-tag"]) {
    rejected(run(t, config({ [flag]: false })), new RegExp(flag));
    rejected(run(t, config({ packages: { ".": { component: "root", [flag]: false } } })), new RegExp(flag));
  }
});

test("CLI requires the configuration in the checkout", (t) => {
  rejected(run(t, undefined), /Check the repository out/);
});

test("CLI has no way to skip initial-version validation", (t) => {
  rejected(run(t, { "bump-minor-pre-major": true, "tag-separator": "@", packages: { ".": { component: "root" } } }), /initial-version/);
});

test("CLI rejects malformed package options even with root defaults", (t) => {
  for (const value of [null, false, "options", 123, []]) {
    rejected(run(t, config({ packages: { malformed: value } })), /package/i);
  }
});

test("CLI accepts native defaults and package release-type variation", (t) => {
  const packages = Object.fromEntries(["simple", "rust", "node", "python", "go", "elixir"].map((type) => [type, { "release-type": type, component: type, ...(type === "go" && { "tag-separator": "/" }) }]));
  const result = run(t, config({ "bump-minor-pre-major": true, "include-v-in-tag": true, "separate-pull-requests": false, packages }));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /starts at 0\.0\.1/);
});

test("CLI escapes policy errors containing workflow-command characters", (t) => {
  const result = run(t, config({ packages: { "pkg%notice\r\n::warning::forged": { draft: true } } }));
  rejected(result, /pkg%25notice%0D%0A::warning::forged/);
  assert.equal(result.stdout.trim().split("\n").length, 1);
});

test("CLI rejects malformed policy booleans in root and packages", (t) => {
  for (const key of ["draft", "include-v-in-tag", "bump-minor-pre-major", "include-component-in-tag", "separate-pull-requests"]) {
    rejected(run(t, config({ [key]: null })), /to a boolean/);
    rejected(run(t, config({ packages: { ".": { [key]: "false" } } })), /to a boolean/);
  }
});

test("CLI accepts a compliant package override of a root setting", (t) => {
  const result = run(t, config({ draft: true, packages: { ".": { component: "root", draft: false } } }));
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("the shipped action validates configuration from a separate installation", (t) => {
  const installation = fs.mkdtempSync(path.join(os.tmpdir(), "release-please-action-"));
  t.after(() => fs.rmSync(installation, { recursive: true, force: true }));
  fs.cpSync(path.resolve(import.meta.dirname, "../../../actions/release-please"), installation, { recursive: true });
  const result = run(t, config(), path.join(installation, "lib/main.mjs"));
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("CLI rejects effective always-bump-patch versioning", (t) => {
  rejected(run(t, config({ versioning: "always-bump-patch" })), /versioning.*always-bump-patch/);
  rejected(run(t, config({ packages: { ".": { versioning: "always-bump-patch" } } })), /versioning.*always-bump-patch/);
  rejected(run(t, config({ versioning: "always-bump-patch", packages: { compliant: { versioning: "default" }, inherited: {} } })), /Package 'inherited'/);
  rejected(run(t, config({ versioning: "always-bump-patch" })), /versioning.*always-bump-patch/);
});

test("CLI accepts explicit compliant versioning overrides and other strategies", (t) => {
  for (const versioning of ["default", "always-bump-minor", "always-bump-major", "service-pack", "prerelease"]) {
    const result = run(t, config({ versioning: "always-bump-patch", packages: { ".": { component: "root", versioning } } }));
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});

test("CLI rejects invalid versioning types rather than masking inherited patch policy", (t) => {
  for (const versioning of [null, false, 1, [], {}]) {
    rejected(run(t, config({ versioning, packages: { ".": { versioning: "default" } } })), /versioning.*string/);
    rejected(run(t, config({ versioning: "always-bump-patch", packages: { ".": { component: "root", versioning } } })), /versioning.*string/);
  }
});

test("CLI rejects a label or release-label other than the shared ones", (t) => {
  for (const key of ["label", "release-label"]) {
    for (const value of ["autorelease: pending", "release:pending,extra", "", null, ["release:pending"]]) {
      rejected(run(t, config({ [key]: value })), new RegExp(`\\\`${key}\\\``));
    }
  }
  rejected(run(t, config({ label: "release:tagged" })), /"release:pending"/);
  rejected(run(t, config({ "release-label": "release:pending" })), /"release:tagged"/);
});

test("CLI accepts the shared labels, set or omitted", (t) => {
  assert.equal(run(t, config()).status, 0);
  const result = run(t, config({ label: "release:pending", "release-label": "release:tagged" }));
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("CLI ignores a package-level label, which release-please drops", (t) => {
  const result = run(t, config({ packages: { ".": { component: "root", label: "other" } } }));
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

function resolved(t, packages, top = {}) {
  return run(t, config({ packages, ...top }));
}

test("CLI rejects a package without an explicit component", (t) => {
  for (const options of [{}, { component: "" }, { component: "  " }, { component: null }]) {
    rejected(resolved(t, { "actions/a": options }), /Package 'actions\/a'.*"component": "<component>"/);
  }
});

test("CLI rejects tags outside <component>@v<version> and says what to add", (t) => {
  rejected(resolved(t, { a: { component: "a", "tag-separator": "-" } }), /Package 'a'.*tag-separator: "-".*Add "tag-separator": "@"/);
  rejected(resolved(t, { a: { component: "a" } }, { "tag-separator": undefined }), /Add "tag-separator": "@"/);
  rejected(resolved(t, { a: { component: "a", "include-component-in-tag": false } }), /Add "include-component-in-tag": true/);
  rejected(resolved(t, { a: { component: "a" } }, { "include-component-in-tag": false }), /Add "include-component-in-tag": true/);
});

test("CLI reports every offending package", (t) => {
  const result = resolved(t, { a: {}, b: { component: "b", "tag-separator": "/" }, c: { component: "c" } });
  rejected(result, /Package 'a'.*Package 'b'/);
  assert.doesNotMatch(result.stdout, /Package 'c'/);
});

test("CLI accepts a package overriding a non-compliant top level", (t) => {
  const result = resolved(t, { a: { component: "a", "tag-separator": "@" } }, { "tag-separator": "-" });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("CLI tags a root Go module v<version> and a nested one <path>/v<version>", (t) => {
  const ok = resolved(t, { ".": { "release-type": "go", "include-component-in-tag": false } });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const nested = resolved(t, { "pkg/api": { "release-type": "go", component: "pkg/api", "tag-separator": "/" } });
  assert.equal(nested.status, 0, nested.stdout + nested.stderr);
  rejected(resolved(t, { ".": { "release-type": "go" } }), /Go module Package '\.'.*`v<version>`.*Add "include-component-in-tag": false/);
  rejected(resolved(t, { "pkg/api": { "release-type": "go", component: "api", "tag-separator": "/" } }), /`pkg\/api\/v<version>`.*Add "component": "pkg\/api"/);
  rejected(resolved(t, { "pkg/api": { "release-type": "go", component: "pkg/api" } }), /Add "tag-separator": "\/"/);
  rejected(resolved(t, { "pkg/api": { "release-type": "go", component: "pkg/api", "tag-separator": "/", "include-v-in-tag": false } }), /include-v-in-tag/);
});

test("CLI takes the Go exception from the top-level release-type unless the package overrides it", (t) => {
  const go = { "release-type": "go", "include-component-in-tag": false };
  assert.equal(resolved(t, { ".": {} }, go).status, 0);
  rejected(resolved(t, { ".": { "release-type": "simple" } }, go), /<component>@v<version>/);
});

test("CLI drops a Go major-version directory from the tag prefix", (t) => {
  const root = { "release-type": "go", "include-component-in-tag": false };
  const sub = (component) => ({ "release-type": "go", component, "tag-separator": "/" });
  assert.equal(resolved(t, { v2: root }).status, 0);
  assert.equal(resolved(t, { "sub/v2": sub("sub") }).status, 0);
  assert.equal(resolved(t, { "sub/v10": sub("sub") }).status, 0);
  rejected(resolved(t, { v2: sub("v2") }), /Package 'v2'.*`v<version>`/);
  rejected(resolved(t, { "sub/v2": sub("sub/v2") }), /`sub\/v<version>`.*Add "component": "sub"/);
  rejected(resolved(t, { "sub/v1": sub("sub") }), /`sub\/v1\/v<version>`.*"component": "sub\/v1"/);
  rejected(resolved(t, { subv2: sub("sub") }), /`subv2\/v<version>`.*"component": "subv2"/);
});

const legacy = (t, packages, value = "true", top = {}) =>
  run(t, config({ packages, ...top }), entry, { "INPUT_LEGACY-V-TAG": value });
const bare = { component: "a", "include-component-in-tag": false };

test("CLI accepts a bare v<version> tag only with legacy-v-tag", (t) => {
  const ok = legacy(t, { a: bare });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(legacy(t, { a: bare }, "").status, 1);
  rejected(legacy(t, { a: bare }, "false"), /Add "include-component-in-tag": true/);
});

test("CLI rejects legacy-v-tag with more than one package", (t) => {
  rejected(legacy(t, { a: bare, b: { ...bare, component: "b" } }), /single package.*It has 2/);
});

test("CLI still accepts the standard format with legacy-v-tag on", (t) => {
  const result = legacy(t, { a: { component: "a" } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("CLI still rejects other violations and bad values with legacy-v-tag on", (t) => {
  rejected(legacy(t, { a: { ...bare, "include-v-in-tag": false } }), /include-v-in-tag/);
  rejected(legacy(t, { a: { component: "a", "tag-separator": "-" } }), /Add "tag-separator": "@"/);
  rejected(legacy(t, { a: bare }, "yes"), /`legacy-v-tag` must be "true" or "false"/);
});
