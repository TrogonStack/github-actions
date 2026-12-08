import fs from "node:fs";
import path from "node:path";

import { getInput, info, setFailed } from "./core.mjs";

// The labels release-please uses to find release pull requests. Terraform
// creates them in every repository, and the configuration cannot change them.
export const RELEASE_LABELS = Object.freeze({
  label: "release:pending",
  "release-label": "release:tagged",
});

export const CONFIG_FILE = ".github/release-please-config.json";

// Policy changes must not alter upstream's behavior for omitted settings.
const releaseRules = Object.freeze({
  "bump-minor-pre-major": { required: true, fallback: false },
  "bump-patch-for-minor-pre-major": { required: false, fallback: false },
  draft: { required: false, fallback: false },
  "draft-pull-request": { required: false, fallback: false },
  prerelease: { required: false, fallback: false },
  "include-v-in-tag": { required: true, fallback: true },
  "include-component-in-tag": {},
  "separate-pull-requests": {},
});

// Thrown for anything a caller can fix in their repository, so main can report
// it as a GitHub error annotation rather than a stack trace.
export class InputError extends Error {}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSet(value) {
  return typeof value === "string" && value.trim().length > 0;
}

// Without `initial-version`, release-please picks the first version itself, so
// a new package ships whatever its defaults happen to be rather than what the
// repository meant.
export function validateInitialVersion(config) {
  if (!isPlainObject(config)) {
    throw new InputError(`${CONFIG_FILE} must be a JSON object.`);
  }

  const packages = config.packages;
  if (!isPlainObject(packages) || Object.keys(packages).length === 0) {
    throw new InputError(`${CONFIG_FILE} has no \`packages\`, so there is nothing to release.`);
  }

  // A top-level value is the default release-please applies to every package,
  // but a package naming its own replaces it, even with an empty value.
  const fallback = config["initial-version"];
  const effective = (options) =>
    isPlainObject(options) && Object.hasOwn(options, "initial-version")
      ? options["initial-version"]
      : fallback;

  const missing = Object.entries(packages)
    .filter(([, options]) => !isSet(effective(options)))
    .map(([name]) => name);

  if (missing.length > 0) {
    throw new InputError(
      `Every package in ${CONFIG_FILE} must set a non-empty \`initial-version\`, or leave it out and let the top level set one. Missing: ${missing.join(", ")}.`,
    );
  }

  return Object.entries(packages).map(
    ([name, options]) => `Package '${name}' starts at ${effective(options)}.`,
  );
}

function packageOptions(config) {
  if (!isPlainObject(config)) {
    throw new InputError(`${CONFIG_FILE} must be a JSON object.`);
  }
  if (!isPlainObject(config.packages) || Object.keys(config.packages).length === 0) {
    throw new InputError(`${CONFIG_FILE} has no \`packages\`, so there is nothing to release.`);
  }
  const packages = Object.entries(config.packages);
  for (const [name, options] of packages) {
    if (!isPlainObject(options)) {
      throw new InputError(`Package '${name}' in ${CONFIG_FILE} must be a JSON object.`);
    }
  }
  return packages;
}

function validateBooleans(options, location) {
  for (const key of Object.keys(releaseRules)) {
    if (Object.hasOwn(options, key) && typeof options[key] !== "boolean") {
      throw new InputError(`${location} must set \`${key}\` to a boolean when provided.`);
    }
  }
}

function validateVersioningType(options, location) {
  if (Object.hasOwn(options, "versioning") && typeof options.versioning !== "string") {
    throw new InputError(`${location} must set \`versioning\` to a string when provided.`);
  }
}

export function validateReleaseDefaults(config) {
  const packages = packageOptions(config);
  validateBooleans(config, CONFIG_FILE);
  validateVersioningType(config, CONFIG_FILE);
  for (const [name, options] of packages) {
    const location = `Package '${name}' in ${CONFIG_FILE}`;
    validateBooleans(options, location);
    validateVersioningType(options, location);
    const versioning = Object.hasOwn(options, "versioning")
      ? options.versioning
      : Object.hasOwn(config, "versioning") ? config.versioning : "default";
    if (versioning === "always-bump-patch") {
      throw new InputError(`${location} must not use \`versioning: always-bump-patch\`, which overrides feature minor releases.`);
    }
    for (const [key, rule] of Object.entries(releaseRules)) {
      if (!Object.hasOwn(rule, "required")) {
        continue;
      }
      const effective = Object.hasOwn(options, key)
        ? options[key]
        : Object.hasOwn(config, key) ? config[key] : rule.fallback;
      if (effective !== rule.required) {
        throw new InputError(`${location} must use \`${key}: ${rule.required}\` to match the shared release defaults.`);
      }
    }
  }
}

// Tags are `<component>@v<version>` everywhere, so a tag names the component it
// releases without a repository-specific convention. Go modules are the one
// exception, because `go get` resolves a version from the tag itself: the module
// at the root is tagged `v<version>` and one in a subdirectory `<path>/v<version>`.
// Go drops a trailing major version directory (`v2` and up) from that prefix, so
// the module in `sub/v2` is tagged `sub/v2.0.0` and the one in `v2` is `v2.0.0`.
// Release-please's own defaults apply to anything left unset, and a package value
// replaces a top-level one.
const SHARED_TAG = Object.freeze({ "include-component-in-tag": true, "include-v-in-tag": true, "tag-separator": "@" });
const RELEASE_PLEASE_TAG_DEFAULTS = Object.freeze({ "include-component-in-tag": true, "include-v-in-tag": true, "tag-separator": "-" });

function goTagPrefix(name) {
  const segments = name.split("/");
  if (/^v([2-9][0-9]*|[1-9][0-9]+)$/.test(segments[segments.length - 1])) {
    segments.pop();
  }
  const prefix = segments.join("/");
  return prefix === "" ? "." : prefix;
}

// The `legacy-v-tag` input is a string from the runner, so anything but an
// explicit boolean is a mistake rather than a silent "false".
export function parseLegacyVTag(value) {
  const text = (value ?? "").trim().toLowerCase();
  if (text === "" || text === "false") return false;
  if (text === "true") return true;
  throw new InputError(`\`legacy-v-tag\` must be "true" or "false", got ${JSON.stringify(value)}.`);
}

// A `go` package is only a Go module when its directory holds a `go.mod`. A
// binary built from a module further up is released by name like any other
// package, since Go never resolves it by tag. A directory missing from the
// checkout, as in a sparse one, proves nothing, so it stays a module, and so
// does the repository root, which is where a module's own go.mod lives.
export function goModuleIn(workspace) {
  return (dir) =>
    path.normalize(dir) === "." || !fs.existsSync(path.join(workspace, dir)) || fs.existsSync(path.join(workspace, dir, "go.mod"));
}

// `legacyVTag` lets a package keep a bare `v<version>` tag for consumers that
// already resolve releases by it. Two packages would collide on that tag, so it
// is only allowed in a repository with a single package.
export function validateTagFormat(config, { legacyVTag = false, isGoModule = () => true } = {}) {
  const entries = packageOptions(config);
  if (legacyVTag && entries.length > 1) {
    throw new InputError(
      `\`legacy-v-tag\` is only allowed when ${CONFIG_FILE} has a single package, because bare \`v<version>\` tags from two packages collide. It has ${entries.length}.`,
    );
  }
  const problems = [];
  for (const [name, options] of entries) {
    const resolve = (key) =>
      Object.hasOwn(options, key) ? options[key] : Object.hasOwn(config, key) ? config[key] : RELEASE_PLEASE_TAG_DEFAULTS[key];
    const declaredType = Object.hasOwn(options, "release-type") ? options["release-type"] : config["release-type"];
    const releaseType = declaredType === "go" && !isGoModule(name) ? "go-binary" : declaredType;
    const resolved = {
      "include-component-in-tag": resolve("include-component-in-tag"),
      "include-v-in-tag": resolve("include-v-in-tag"),
      "tag-separator": resolve("tag-separator"),
      component: Object.hasOwn(options, "component") ? options.component : undefined,
    };

    if (
      legacyVTag &&
      releaseType !== "go" &&
      resolved["include-component-in-tag"] === false &&
      resolved["include-v-in-tag"] === true
    ) {
      continue;
    }

    let expected;
    let format;
    const prefix = releaseType === "go" ? goTagPrefix(name) : undefined;
    if (releaseType === "go" && prefix === ".") {
      expected = { "include-component-in-tag": false, "include-v-in-tag": true };
      format = "`v<version>`";
    } else if (releaseType === "go") {
      expected = { "include-component-in-tag": true, "include-v-in-tag": true, "tag-separator": "/", component: prefix };
      format = `\`${prefix}/v<version>\``;
    } else {
      expected = { ...SHARED_TAG, component: isSet(resolved.component) ? resolved.component : "<component>" };
      format = "`<component>@v<version>`";
    }

    // Outside Go any non-empty component is acceptable, so only its absence is wrong.
    const wrong = Object.entries(expected).filter(([key, value]) =>
      key === "component" && releaseType !== "go" ? !isSet(resolved.component) : resolved[key] !== value,
    );
    if (wrong.length === 0) {
      continue;
    }
    const shown = (value) => (value === undefined ? "unset" : JSON.stringify(value));
    const current = Object.keys(expected).map((key) => `${key}: ${shown(resolved[key])}`).join(", ");
    const add = wrong.map(([key, value]) => `"${key}": ${JSON.stringify(value)}`).join(", ");
    const kind = releaseType === "go" ? "Go module " : "";
    problems.push(
      `${kind}Package '${name}' in ${CONFIG_FILE} must tag releases as ${format} but resolves to ${current}. Add ${add} to the package.`,
    );
  }

  if (problems.length > 0) {
    throw new InputError(`Release tags must follow the shared format. ${problems.join(" ")}`);
  }
}

// Release commits come from a GitHub App, which GitHub signs and attributes on
// its own. A `Signed-off-by` trailer would name an account that did not write
// the commit, and a bot cannot make the DCO attestation a sign-off stands for.
export function rejectSignoff(config) {
  if (!isPlainObject(config)) {
    throw new InputError(`${CONFIG_FILE} must be a JSON object.`);
  }
  if (Object.hasOwn(config, "signoff")) {
    throw new InputError(
      `${CONFIG_FILE} must not set \`signoff\`. Release commits come from the GitHub App, which GitHub signs and attributes on its own.`,
    );
  }
}

// Release-please takes a comma-separated list, so only the exact expected
// string is accepted: anything else would add or replace labels. Only the top
// level is read by release-please 17 (a package-level `label` is parsed and
// then dropped when package settings merge), so packages are not checked.
export function validateLabels(config) {
  if (!isPlainObject(config)) {
    throw new InputError(`${CONFIG_FILE} must be a JSON object.`);
  }
  for (const [key, expected] of Object.entries(RELEASE_LABELS)) {
    if (Object.hasOwn(config, key) && config[key] !== expected) {
      throw new InputError(`${CONFIG_FILE} must not set \`${key}\` to anything but "${expected}", or leave it out. The action sets it for every repository.`);
    }
  }
}

// Installation tokens are the only credential that is short-lived, scoped to
// the repositories an App is installed on, and not tied to a person. The
// workflow's own token is one too, but GitHub does not let what it pushes start
// other workflows, so the release would never publish.
// Messages name the kind of token, never any part of its value.
const PERSONAL_TOKEN_PREFIXES = Object.freeze({
  ghp_: "a classic personal access token",
  github_pat_: "a fine-grained personal access token",
  gho_: "an OAuth user token",
  ghu_: "a GitHub App user token",
});

export function validateToken(token, workflowToken) {
  const fix = "Mint a GitHub App installation token with actions/create-github-app-token and pass it as `token`.";
  if (!isSet(token)) {
    throw new InputError(`\`token\` is empty. ${fix}`);
  }
  for (const [prefix, kind] of Object.entries(PERSONAL_TOKEN_PREFIXES)) {
    if (token.startsWith(prefix)) {
      throw new InputError(`\`token\` is ${kind}, which acts as a person. ${fix}`);
    }
  }
  if (isSet(workflowToken) && token === workflowToken) {
    throw new InputError(`\`token\` is the workflow's own github.token, whose tags do not start other workflows. ${fix}`);
  }
  if (!token.startsWith("ghs_")) {
    throw new InputError(`\`token\` is not a GitHub App installation token. ${fix}`);
  }
}

export function readConfig(workspace) {
  const file = path.join(workspace, CONFIG_FILE);

  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    throw new InputError(
      `Could not read ${CONFIG_FILE}. Check the repository out before this action.`,
    );
  }

  try {
    return JSON.parse(text);
  } catch (thrown) {
    throw new InputError(`${CONFIG_FILE} is not valid JSON: ${thrown.message}`);
  }
}

export function main() {
  try {
    validateToken(getInput("token"), process.env.WORKFLOW_TOKEN);
    const workspace = process.env.GITHUB_WORKSPACE ?? process.cwd();
    const config = readConfig(workspace);
    validateReleaseDefaults(config);
    validateTagFormat(config, { legacyVTag: parseLegacyVTag(getInput("legacy-v-tag")), isGoModule: goModuleIn(workspace) });
    rejectSignoff(config);
    validateLabels(config);
    const logs = validateInitialVersion(config);

    for (const line of logs) {
      info(line);
    }
  } catch (thrown) {
    if (thrown instanceof InputError || thrown instanceof TypeError) {
      setFailed(thrown.message);
      return;
    }
    throw thrown;
  }
}
