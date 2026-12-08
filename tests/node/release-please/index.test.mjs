import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  CONFIG_FILE,
  InputError,
  readConfig,
  validateInitialVersion,
  validateReleaseDefaults,
  validateTagFormat,
  goModuleIn,
  parseLegacyVTag,
  validateLabels,
  rejectSignoff,
  validateToken,
} from "../../../actions/release-please/lib/index.mjs";

// assert.throws does not hand back the error, and every failure case here is
// about the message it carries.
function failure(run) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof InputError, `not an InputError: ${error}`);
    return error;
  }
  assert.fail("expected an InputError");
}

test("every package setting initial-version passes", () => {
  const logs = validateInitialVersion({
    packages: {
      "actions/a": { component: "a", "initial-version": "0.0.1" },
      "actions/b": { component: "b", "initial-version": "1.0.0" },
    },
  });
  assert.deepEqual(logs, [
    "Package 'actions/a' starts at 0.0.1.",
    "Package 'actions/b' starts at 1.0.0.",
  ]);
});

test("a top-level initial-version covers every package", () => {
  const logs = validateInitialVersion({
    "initial-version": "0.0.1",
    packages: { ".": { component: "root" } },
  });
  assert.deepEqual(logs, ["Package '.' starts at 0.0.1."]);
});

test("a package value wins over the top-level one", () => {
  const logs = validateInitialVersion({
    "initial-version": "0.0.1",
    packages: { ".": { "initial-version": "0.1.0" } },
  });
  assert.deepEqual(logs, ["Package '.' starts at 0.1.0."]);
});

test("an empty package value is not rescued by the top-level one", () => {
  const error = failure(() =>
    validateInitialVersion({
      "initial-version": "0.0.1",
      packages: {
        "actions/a": {},
        "actions/b": { "initial-version": "" },
        "actions/c": { "initial-version": null },
      },
    }),
  );
  assert.match(error.message, /Missing: actions\/b, actions\/c\.$/);
});

test("a package without initial-version fails and is named", () => {
  const error = failure(() =>
    validateInitialVersion({
      packages: {
        "actions/a": { "initial-version": "0.0.1" },
        "actions/b": { component: "b" },
        "actions/c": {},
      },
    }),
  );
  assert.match(error.message, /Missing: actions\/b, actions\/c\.$/);
});

test("an empty initial-version is not set", () => {
  const error = failure(() =>
    validateInitialVersion({ packages: { ".": { "initial-version": "  " } } }),
  );
  assert.match(error.message, /Missing: \.\.$/);
});

test("a non-string initial-version is not set", () => {
  failure(() => validateInitialVersion({ packages: { ".": { "initial-version": 1 } } }));
});

test("a config without packages fails", () => {
  const error = failure(() => validateInitialVersion({ "release-type": "simple" }));
  assert.match(error.message, /has no `packages`/);
});

test("an empty packages object fails", () => {
  failure(() => validateInitialVersion({ packages: {} }));
});

test("a config that is not an object fails", () => {
  failure(() => validateInitialVersion([]));
});

function workspace(contents) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "release-please-"));
  if (contents !== undefined) {
    fs.mkdirSync(path.join(root, ".github"));
    fs.writeFileSync(path.join(root, CONFIG_FILE), contents);
  }
  return root;
}

test("readConfig parses the configuration in the workspace", () => {
  const root = workspace(JSON.stringify({ packages: { ".": {} } }));
  assert.deepEqual(readConfig(root), { packages: { ".": {} } });
});

test("readConfig asks for a checkout when the file is absent", () => {
  const error = failure(() => readConfig(workspace()));
  assert.match(error.message, /Check the repository out before this action/);
});

test("readConfig rejects invalid JSON", () => {
  const error = failure(() => readConfig(workspace("{")));
  assert.match(error.message, /is not valid JSON/);
});

test("the repository's own configuration passes", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  validateInitialVersion(readConfig(root));
});

const defaults = {
  "bump-minor-pre-major": true,
  "bump-patch-for-minor-pre-major": false,
  draft: false,
  "draft-pull-request": false,
  prerelease: false,
  "include-v-in-tag": true,
};

test("omitted policy settings use compatible native defaults", () => {
  validateReleaseDefaults({ "bump-minor-pre-major": true, packages: { ".": {} } });
});

test("omitted bump-minor-pre-major is rejected because the native default releases 1.0.0 on a breaking change", () => {
  const error = failure(() => validateReleaseDefaults({ packages: { ".": {} } }));
  assert.ok(error.message.includes("bump-minor-pre-major: true"));
});

test("effective policy settings inherit root or native defaults", () => {
  validateReleaseDefaults({ ...defaults, packages: { ".": {}, other: { ...defaults } } });
  for (const [key, expected] of Object.entries(defaults)) {
    validateReleaseDefaults({
      ...defaults,
      [key]: !expected,
      packages: { ".": { [key]: expected }, other: { [key]: expected } },
    });
    const error = failure(() => validateReleaseDefaults({
      ...defaults,
      [key]: !expected,
      packages: { compliant: { [key]: expected }, inherited: {} },
    }));
    assert.match(error.message, /Package 'inherited'/);
    assert.ok(error.message.includes(`${key}: ${expected}`));
  }
});

test("invalid root booleans fail even when all packages shadow the setting", () => {
  for (const [key, expected] of Object.entries(defaults)) {
    for (const value of [null, "false", 0, undefined, [], {}]) {
      const error = failure(() => validateReleaseDefaults({
        [key]: value,
        packages: { ".": { [key]: expected } },
      }));
      assert.match(error.message, /to a boolean/);
      assert.ok(error.message.includes(key));
    }
  }
});

test("explicit package null and strings are not rescued by root policy defaults", () => {
  for (const [key, expected] of Object.entries(defaults)) {
    for (const value of [null, "false", 0, undefined, [], {}]) {
      const error = failure(() => validateReleaseDefaults({
        ...defaults,
        [key]: expected,
        packages: { malformed: { [key]: value } },
      }));
      assert.match(error.message, /Package 'malformed'/);
      assert.match(error.message, /to a boolean/);
    }
    validateReleaseDefaults({ ...defaults, [key]: expected, packages: { ".": { [key]: expected } } });
  }
});

test("strategy booleans may vary but must actually be booleans", () => {
  for (const key of ["include-component-in-tag", "separate-pull-requests"]) {
    for (const value of [true, false]) {
      validateReleaseDefaults({ ...defaults, [key]: value, packages: { ".": {}, opposite: { [key]: !value } } });
    }
    for (const value of [null, "true", 1]) {
      failure(() => validateReleaseDefaults({ ...defaults, [key]: value, packages: { ".": {} } }));
      failure(() => validateReleaseDefaults({ ...defaults, packages: { ".": { [key]: value } } }));
    }
  }
});

test("release strategies and unknown extra settings remain caller-owned", () => {
  validateReleaseDefaults({
    "bump-minor-pre-major": true,
    "release-type": "simple",
    "tag-separator": "@",
    plugins: [{ type: "cargo-workspace", "merge": false }],
    "custom-setting": null,
    packages: Object.fromEntries(["simple", "rust", "node", "python", "go", "elixir"].map((type) => [type, {
      "release-type": type,
      component: type,
      "tag-separator": "-",
      "custom-setting": { enabled: "caller-specific" },
    }])),
  });
});

test("policy validation requires a nonempty package object and valid option objects", () => {
  for (const config of [null, false, [], "config", {}, { packages: {} }, { packages: [] }]) {
    failure(() => validateReleaseDefaults(config));
  }
  for (const options of [null, false, [], "options", 1]) {
    const error = failure(() => validateReleaseDefaults({ packages: { invalid: options } }));
    assert.match(error.message, /Package 'invalid'.*JSON object/);
  }
});

test("signoff is rejected whenever the key is present", () => {
  for (const signoff of [undefined, "", "Example Bot", null, false]) {
    const error = failure(() => rejectSignoff({ signoff }));
    assert.match(error.message, /signoff/);
  }
  failure(() => rejectSignoff([]));
  rejectSignoff({ packages: { ".": {} } });
});

test("token must be a GitHub App installation token other than the workflow's", () => {
  const app = `ghs_${"a".repeat(36)}`;
  const workflow = `ghs_${"w".repeat(36)}`;
  for (const token of [`ghp_${"p".repeat(36)}`, `github_pat_${"p".repeat(60)}`, `gho_${"o".repeat(36)}`, `ghu_${"u".repeat(36)}`, workflow, "opaque", "", "  ", undefined]) {
    const error = failure(() => validateToken(token, workflow));
    if (token?.trim()) assert.ok(!error.message.includes(token), "the token must never appear in the message");
  }
  validateToken(app, workflow);
  validateToken(app, undefined);
});

test("the repository's own configuration satisfies mandatory release validation", () => {
  const root = path.resolve(import.meta.dirname, "../../..");
  const config = readConfig(root);
  validateReleaseDefaults(config);
  rejectSignoff(config);
});

test("always-bump-patch versioning is rejected at its effective package value", () => {
  failure(() => validateReleaseDefaults({ "bump-minor-pre-major": true, versioning: "always-bump-patch", packages: { ".": {} } }));
  failure(() => validateReleaseDefaults({ "bump-minor-pre-major": true, packages: { ".": { versioning: "always-bump-patch" } } }));
  const error = failure(() => validateReleaseDefaults({
    "bump-minor-pre-major": true,
    versioning: "always-bump-patch",
    packages: { compliant: { versioning: "default" }, inherited: {} },
  }));
  assert.match(error.message, /Package 'inherited'.*versioning: always-bump-patch/);
  validateReleaseDefaults({
    "bump-minor-pre-major": true,
    versioning: "always-bump-patch",
    packages: { ".": { versioning: "default" } },
  });
});

test("versioning preserves valid strings and own-property overrides", () => {
  for (const versioning of ["default", "always-bump-minor", "always-bump-major", "service-pack", "prerelease", "custom-strategy", ""]) {
    validateReleaseDefaults({ "bump-minor-pre-major": true, versioning, packages: { ".": {} } });
    validateReleaseDefaults({ "bump-minor-pre-major": true, versioning: "always-bump-patch", packages: { ".": { versioning } } });
  }
  for (const versioning of [null, false, 1, undefined, [], {}]) {
    failure(() => validateReleaseDefaults({ versioning, packages: { ".": { versioning: "default" } } }));
    failure(() => validateReleaseDefaults({ versioning: "always-bump-patch", packages: { ".": { versioning } } }));
  }
});

test("labels may be omitted or exactly the shared values", () => {
  validateLabels({ packages: {} });
  validateLabels({ label: "release:pending", "release-label": "release:tagged", packages: {} });
});

test("any other label value is rejected, including comma-separated lists", () => {
  for (const value of ["autorelease: pending", "release:pending,release:tagged", "release:pending,", " release:pending", "", null, 1, ["release:pending"]]) {
    assert.match(failure(() => validateLabels({ label: value })).message, /`label`.*"release:pending"/);
  }
  assert.match(failure(() => validateLabels({ "release-label": "release:pending" })).message, /`release-label`.*"release:tagged"/);
});

test("package-level labels are not honored by release-please, so they are not policed", () => {
  validateLabels({ packages: { ".": { label: "anything", "release-label": "anything" } } });
});

test("the repository's own configuration follows the shared tag format", () => {
  validateTagFormat(readConfig(path.resolve(import.meta.dirname, "../../..")));
});

test("tag format falls back to release-please defaults and names every violation", () => {
  const error = failure(() => validateTagFormat({ packages: { a: { component: "a" }, b: { component: "b", "tag-separator": "@" }, c: {} } }));
  assert.match(error.message, /Package 'a'.*tag-separator: "-"/);
  assert.match(error.message, /Package 'c'.*component: unset/);
  assert.doesNotMatch(error.message, /Package 'b'/);
});

test("a Go module is tagged from its path", () => {
  validateTagFormat({ "release-type": "go", packages: { ".": { "include-component-in-tag": false }, "x/y": { component: "x/y", "tag-separator": "/" } } });
});

test("a Go binary without its own go.mod is tagged by name", () => {
  const config = { "release-type": "go", packages: { "cmd/tool": { component: "tool", "tag-separator": "@" } } };
  validateTagFormat(config, { isGoModule: () => false });
  assert.throws(() => validateTagFormat(config), /Go module.*cmd\/tool\/v<version>/);
  assert.throws(
    () => validateTagFormat({ "release-type": "go", packages: { "cmd/tool": { component: "tool" } } }, { isGoModule: () => false }),
    /tag-separator/,
  );
});

test("goModuleIn reads go.mod from the checkout", () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "go-module-"));
  fs.mkdirSync(path.join(workspace, "cmd/tool"), { recursive: true });
  fs.mkdirSync(path.join(workspace, "sub"), { recursive: true });
  fs.writeFileSync(path.join(workspace, "sub/go.mod"), "module example.com/sub\n");
  const isGoModule = goModuleIn(workspace);
  assert.equal(isGoModule("cmd/tool"), false);
  assert.equal(isGoModule("sub"), true);
  assert.equal(isGoModule("missing"), true);
  assert.equal(isGoModule("."), true);
});

test("legacy-v-tag accepts a bare v<version> tag only when opted in", () => {
  const bare = { packages: { a: { component: "a", "include-component-in-tag": false, "tag-separator": "@" } } };
  validateTagFormat(bare, { legacyVTag: true });
  assert.throws(() => validateTagFormat(bare), /include-component-in-tag/);
  assert.throws(() => validateTagFormat(bare, { legacyVTag: false }), /include-component-in-tag/);
});

test("legacy-v-tag is rejected with more than one package", () => {
  const options = { component: "a", "include-component-in-tag": false, "tag-separator": "@" };
  assert.throws(() => validateTagFormat({ packages: { a: options, b: { ...options, component: "b" } } }, { legacyVTag: true }), /single package/);
});

test("legacy-v-tag leaves the standard format and Go rules in force", () => {
  validateTagFormat({ packages: { a: { component: "a", "tag-separator": "@" } } }, { legacyVTag: true });
  assert.throws(() => validateTagFormat({ packages: { a: { component: "a" } } }, { legacyVTag: true }), /tag-separator/);
  assert.throws(
    () => validateTagFormat({ "release-type": "go", packages: { "x/y": { "include-component-in-tag": false } } }, { legacyVTag: true }),
    /Go module/,
  );
});

test("legacy-v-tag parses only explicit booleans", () => {
  assert.equal(parseLegacyVTag(undefined), false);
  assert.equal(parseLegacyVTag(""), false);
  assert.equal(parseLegacyVTag("false"), false);
  assert.equal(parseLegacyVTag(" true "), true);
  assert.throws(() => parseLegacyVTag("yes"), /must be "true" or "false"/);
});
