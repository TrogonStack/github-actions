import fs from "node:fs";
import path from "node:path";

import { getInput, info, setFailed } from "./core.mjs";
import { migrateLegacyLabels, RELEASE_LABELS } from "./migrate-labels.mjs";

export { RELEASE_LABELS };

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

export async function main() {
  try {
    validateToken(getInput("token"), process.env.WORKFLOW_TOKEN);
    const config = readConfig(process.env.GITHUB_WORKSPACE ?? process.cwd());
    validateReleaseDefaults(config);
    rejectSignoff(config);
    validateLabels(config);
    const logs = validateInitialVersion(config);

    for (const line of logs) {
      info(line);
    }

    let migrated;
    try {
      migrated = await migrateLegacyLabels({
        token: getInput("token"),
        repository: process.env.GITHUB_REPOSITORY,
        apiUrl: process.env.GITHUB_API_URL ?? "https://api.github.com",
      });
    } catch (thrown) {
      // Reported as an annotation like any other failure of this step. The
      // message names the request and status, never the token.
      setFailed(`Could not relabel legacy release pull requests: ${thrown.message}`);
      return;
    }
    info(`Relabeled ${migrated} pending release pull request(s) from the legacy autorelease label.`);
  } catch (thrown) {
    if (thrown instanceof InputError || thrown instanceof TypeError) {
      setFailed(thrown.message);
      return;
    }
    throw thrown;
  }
}
