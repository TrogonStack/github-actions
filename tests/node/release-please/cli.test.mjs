import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const stub = path.resolve(import.meta.dirname, "fixtures/empty-github.mjs");
const entry = path.resolve(import.meta.dirname, "../../../actions/release-please/lib/main.mjs");

function config(overrides = {}) {
  return {
    "initial-version": "0.0.1",
    "bump-minor-pre-major": true,
    packages: { ".": {} },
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
  const result = spawnSync(process.execPath, ["--import", tokens.STUB ?? stub, script], {
    env: {
      ...process.env,
      GITHUB_REPOSITORY: "example/repository",
      GITHUB_API_URL: "https://api.github.test",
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
    rejected(run(t, config({ packages: { ".": { [flag]: true } } })), new RegExp(flag));
  }
  for (const flag of ["bump-minor-pre-major", "include-v-in-tag"]) {
    rejected(run(t, config({ [flag]: false })), new RegExp(flag));
    rejected(run(t, config({ packages: { ".": { [flag]: false } } })), new RegExp(flag));
  }
});

test("CLI requires the configuration in the checkout", (t) => {
  rejected(run(t, undefined), /Check the repository out/);
});

test("CLI has no way to skip initial-version validation", (t) => {
  rejected(run(t, { "bump-minor-pre-major": true, packages: { ".": {} } }), /initial-version/);
});

test("CLI rejects malformed package options even with root defaults", (t) => {
  for (const value of [null, false, "options", 123, []]) {
    rejected(run(t, config({ packages: { malformed: value } })), /package/i);
  }
});

test("CLI accepts native defaults and package release-type variation", (t) => {
  const packages = Object.fromEntries(["simple", "rust", "node", "python", "go", "elixir"].map((type) => [type, { "release-type": type }]));
  const result = run(t, config({ "bump-minor-pre-major": true, "include-component-in-tag": false, "include-v-in-tag": true, "tag-separator": "-", "separate-pull-requests": false, packages }));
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
  const result = run(t, config({ draft: true, packages: { ".": { draft: false } } }));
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
    const result = run(t, config({ versioning: "always-bump-patch", packages: { ".": { versioning } } }));
    assert.equal(result.status, 0, result.stdout + result.stderr);
  }
});

test("CLI rejects invalid versioning types rather than masking inherited patch policy", (t) => {
  for (const versioning of [null, false, 1, [], {}]) {
    rejected(run(t, config({ versioning, packages: { ".": { versioning: "default" } } })), /versioning.*string/);
    rejected(run(t, config({ versioning: "always-bump-patch", packages: { ".": { versioning } } })), /versioning.*string/);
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
  const result = run(t, config({ packages: { ".": { label: "other" } } }));
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test("CLI looks for pull requests with the legacy pending label after validating", (t) => {
  const log = path.join(os.tmpdir(), `release-please-stub-${process.pid}-${Date.now()}.log`);
  t.after(() => fs.rmSync(log, { force: true }));
  const result = run(t, config(), entry, { STUB_LOG: log });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const requests = fs.readFileSync(log, "utf8");
  assert.match(requests, /GET https:\/\/api\.github\.test\/repos\/example\/repository\/issues\?.*labels=autorelease%3A%20pending/);
  assert.doesNotMatch(requests, /tagged/);
  assert.match(result.stdout, /Relabeled 0 pending release pull request/);

  const invalid = path.join(os.tmpdir(), `release-please-stub-invalid-${process.pid}-${Date.now()}.log`);
  t.after(() => fs.rmSync(invalid, { force: true }));
  rejected(run(t, config({ label: "x" }), entry, { STUB_LOG: invalid }), /label/);
  assert.equal(fs.existsSync(invalid), false, "an invalid configuration must not reach the API");
});

test("CLI fails the step with a readable annotation when relabeling fails, without the token", (t) => {
  const failing = path.resolve(import.meta.dirname, "fixtures/forbidden-github.mjs");
  const result = run(t, config(), entry, { STUB: failing });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /::error::Could not relabel legacy release pull requests: GET \/issues failed with HTTP 403/);
  assert.equal(result.stderr, "");
  assert.ok(!result.stdout.includes(APP_TOKEN));
});
