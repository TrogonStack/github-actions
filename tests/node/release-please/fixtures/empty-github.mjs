import fs from "node:fs";

// Stands in for the GitHub API: no pull request carries a legacy label, and
// every request is appended to the file named by STUB_LOG.
globalThis.fetch = async (input, init) => {
  if (process.env.STUB_LOG) fs.appendFileSync(process.env.STUB_LOG, `${init?.method ?? "GET"} ${input}\n`);
  return new Response("[]", { headers: { "content-type": "application/json" } });
};
