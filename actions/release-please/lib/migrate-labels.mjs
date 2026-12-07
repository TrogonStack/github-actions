// The labels release-please uses to find release pull requests. Terraform
// creates them in every repository, and the configuration cannot change them.
export const RELEASE_LABELS = Object.freeze({
  label: "release:pending",
  "release-label": "release:tagged",
});

// release-please finds an open release pull request, and a merged one it has
// not tagged yet, by the `label` setting, so a pull request still carrying the
// legacy label would stop being recognized once that setting changes. The
// `release-label` setting is only ever applied after tagging and never searched
// for, so `autorelease: tagged` on past releases is left alone.
export const LEGACY_LABEL = Object.freeze({ from: "autorelease: pending", to: RELEASE_LABELS.label });

const BRANCH_PREFIX = "release-please--";
const PAGE_SIZE = 100;

export async function migrateLegacyLabels({ fetch = globalThis.fetch, token, repository, apiUrl = "https://api.github.com" }) {
  const base = `${apiUrl.replace(/\/$/, "")}/repos/${repository}`;

  async function call(method, route, body, { allow = [] } = {}) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "trogonstack-release-please-action",
        "x-github-api-version": "2022-11-28",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (allow.includes(response.status)) return undefined;
    if (!response.ok) {
      throw new Error(`${method} ${route.split("?")[0]} failed with HTTP ${response.status} while migrating release labels.`);
    }
    return response.status === 204 ? undefined : response.json();
  }

  // Collected before any label changes, because relabeling shrinks the result
  // set and would make a later page skip entries.
  async function labeled(label) {
    const numbers = [];
    for (let page = 1; ; page += 1) {
      const items = await call("GET", `/issues?state=all&per_page=${PAGE_SIZE}&page=${page}&labels=${encodeURIComponent(label)}`);
      numbers.push(...items.filter((item) => item.pull_request).map((item) => item.number));
      if (items.length < PAGE_SIZE) return numbers;
    }
  }

  let migrated = 0;
  {
    const { from, to } = LEGACY_LABEL;
    for (const number of await labeled(from)) {
      const pull = await call("GET", `/pulls/${number}`);
      const sameRepository = pull.head?.repo?.full_name?.toLowerCase() === repository.toLowerCase();
      // A closed pull request that never merged is not one release-please reads.
      const relevant = pull.state === "open" || Boolean(pull.merged_at);
      if (!sameRepository || !relevant || !pull.head.ref.startsWith(BRANCH_PREFIX)) continue;
      // Adding first means an interrupted run leaves the old label behind to be
      // retried, never a pull request with neither.
      await call("POST", `/issues/${number}/labels`, { labels: [to] });
      await call("DELETE", `/issues/${number}/labels/${encodeURIComponent(from)}`, undefined, { allow: [404] });
      migrated += 1;
    }
  }
  return migrated;
}
