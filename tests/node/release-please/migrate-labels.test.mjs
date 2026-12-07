import assert from "node:assert/strict";
import { test } from "node:test";

import { migrateLegacyLabels } from "../../../actions/release-please/lib/migrate-labels.mjs";

const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

function github({ issues = {}, pulls = {}, failDelete = false, plain = false }) {
  const calls = [];
  const labels = new Map(Object.entries(issues).map(([label, numbers]) => [label, [...numbers]]));
  const fetch = async (input, init = {}) => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    calls.push({ method, path: url.pathname + url.search, body: init.body && JSON.parse(init.body), auth: init.headers.authorization });
    const route = url.pathname.replace("/repos/example/repository", "");
    if (route === "/issues") {
      const numbers = labels.get(url.searchParams.get("labels")) ?? [];
      return json(numbers.map((number) => ({ number, pull_request: {} })).concat(url.searchParams.get("labels") === "autorelease: pending" && plain ? [{ number: 9999 }] : []));
    }
    if (route.startsWith("/pulls/")) return json(pulls[Number(route.slice(7))]);
    if (method === "POST") return json([]);
    if (method === "DELETE") return failDelete ? json({}, 404) : new Response(null, { status: 204 });
    return json({}, 500);
  };
  return { fetch, calls };
}

const pr = (ref, extra = {}) => ({ state: "open", merged_at: null, head: { ref, repo: { full_name: "example/repository" } }, ...extra });
const options = (fetch) => ({ fetch, token: "ghs_x", repository: "example/repository", apiUrl: "https://api.github.com" });

test("open and merged release pull requests are relabeled, adding before removing", async () => {
  const { fetch, calls } = github({
    issues: { "autorelease: pending": [1, 2], "autorelease: tagged": [3] },
    pulls: {
      1: pr("release-please--branches--main--components--a"),
      2: pr("release-please--branches--main", { state: "closed", merged_at: "2026-01-01T00:00:00Z" }),
      3: pr("release-please--branches--main", { state: "closed", merged_at: "2026-01-01T00:00:00Z" }),
    },
  });
  assert.equal(await migrateLegacyLabels(options(fetch)), 3);
  const writes = calls.filter((call) => call.method !== "GET").map((call) => `${call.method} ${call.path} ${JSON.stringify(call.body ?? null)}`);
  assert.deepEqual(writes, [
    'POST /repos/example/repository/issues/1/labels {"labels":["release:pending"]}',
    "DELETE /repos/example/repository/issues/1/labels/autorelease%3A%20pending null",
    'POST /repos/example/repository/issues/2/labels {"labels":["release:pending"]}',
    "DELETE /repos/example/repository/issues/2/labels/autorelease%3A%20pending null",
    'POST /repos/example/repository/issues/3/labels {"labels":["release:tagged"]}',
    "DELETE /repos/example/repository/issues/3/labels/autorelease%3A%20tagged null",
  ]);
  assert.ok(calls.every((call) => call.auth === "Bearer ghs_x"));
});

test("only same-repository release-please branches that release-please reads are touched", async () => {
  const { fetch, calls } = github({
    issues: { "autorelease: pending": [1, 2, 3, 4] },
    pulls: {
      1: pr("feature/x"),
      2: pr("release-please--branches--main", { state: "closed", merged_at: null }),
      3: pr("release-please--branches--main", { head: { ref: "release-please--branches--main", repo: { full_name: "fork/repository" } } }),
      4: pr("release-please--branches--main", { head: { ref: "release-please--branches--main", repo: null } }),
    },
  });
  assert.equal(await migrateLegacyLabels(options(fetch)), 0);
  assert.deepEqual(calls.filter((call) => call.method !== "GET"), []);
});

test("a rerun with nothing legacy left makes only the two list requests", async () => {
  const { fetch, calls } = github({});
  assert.equal(await migrateLegacyLabels(options(fetch)), 0);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((call) => call.method === "GET" && call.path.startsWith("/repos/example/repository/issues?state=all")));
});

test("a label already removed is not an error, and plain issues are ignored", async () => {
  const { fetch } = github({ issues: { "autorelease: pending": [1] }, pulls: { 1: pr("release-please--branches--main") }, failDelete: true, plain: true });
  assert.equal(await migrateLegacyLabels(options(fetch)), 1);
});

test("pagination collects every page before relabeling", async () => {
  const numbers = Array.from({ length: 101 }, (_, index) => index + 1);
  const pages = [];
  const fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/issues")) {
      const page = Number(url.searchParams.get("page"));
      pages.push(page);
      if (url.searchParams.get("labels") !== "autorelease: pending") return json([]);
      return json(numbers.slice((page - 1) * 100, page * 100).map((number) => ({ number, pull_request: {} })));
    }
    if (url.pathname.includes("/pulls/")) return json(pr("feature/x"));
    return json({}, 500);
  };
  assert.equal(await migrateLegacyLabels(options(fetch)), 0);
  assert.deepEqual(pages, [1, 2, 1]);
});

test("an API failure stops the run without leaking the token", async () => {
  const fetch = async () => json({ message: "nope" }, 403);
  await assert.rejects(migrateLegacyLabels(options(fetch)), (error) => /HTTP 403/.test(error.message) && !error.message.includes("ghs_x"));
});
