// A GitHub API that refuses every request.
globalThis.fetch = async () => new Response("{}", { status: 403 });
