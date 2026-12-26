import { test } from "node:test";
import assert from "node:assert/strict";
import { PlanePagesClient } from "../src/plane-pages.mjs";

function mockFetch({ csrf = "csrf123", session = "sid1" } = {}) {
  const calls = [];
  const pages = [];
  const res = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      getSetCookie: () => headers.cookies || [],
      get: (k) => (k.toLowerCase() === "set-cookie" ? (headers.cookies || []).join(", ") : headers[k]),
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  });
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body });
    const u = new URL(url);
    if (u.pathname === "/auth/get-csrf-token/") {
      return res(200, { csrf_token: csrf }, { cookies: [`csrftoken=${csrf}; Path=/`] });
    }
    if (u.pathname === "/auth/sign-in/") {
      assert.equal(opts.method, "POST");
      assert.equal(opts.headers["x-csrftoken"], csrf);
      return res(302, "", { cookies: [`session-id=${session}; Path=/`] });
    }
    const m = u.pathname.match(/^\/api\/workspaces\/([^/]+)\/projects\/([^/]+)\/pages\/(.*)$/);
    if (m) {
      assert.match(opts.headers.cookie || "", new RegExp(`session-id=${session}`));
      const tail = m[3];
      if (!tail && opts.method === "GET") return res(200, pages);
      if (!tail && opts.method === "POST") {
        assert.match(opts.headers.cookie || "", /csrftoken=/);
        const body = JSON.parse(opts.body);
        const page = { id: `p${pages.length + 1}`, name: body.name, description_html: body.description_html || "<p></p>", archived_at: null };
        pages.push(page);
        return res(201, page);
      }
      const id = tail.replace(/\/$/, "").split("/")[0];
      const page = pages.find((p) => p.id === id);
      if (!page) return res(404, { error: "not found" });
      if (opts.method === "GET") return res(200, page);
      if (tail.endsWith("/archive/") && opts.method === "POST") {
        page.archived_at = new Date().toISOString();
        return res(200, page);
      }
      if (opts.method === "PATCH") {
        Object.assign(page, { name: JSON.parse(opts.body).name ?? page.name, description_html: JSON.parse(opts.body).description_html ?? page.description_html });
        return res(200, page);
      }
      if (opts.method === "DELETE") {
        pages.splice(pages.indexOf(page), 1);
        return res(204, "");
      }
    }
    return res(404, { error: "not found" });
  };
  return { fetchImpl, calls, pages };
}

test("PlanePagesClient: login (CSRF + session) and project page create/update/idempotent", async () => {
  const mock = mockFetch();
  const client = new PlanePagesClient({
    baseUrl: "http://plane.local",
    workspace: "flexale",
    email: "a@b.c",
    password: "secret",
    fetchImpl: mock.fetchImpl,
  });
  await client.login();
  let r = await client.ensurePage("proj1", { name: "Home", descriptionHtml: "<h1>Home</h1>" });
  assert.equal(r.created, true);
  assert.equal(r.page.id, "p1");
  r = await client.ensurePage("proj1", { name: "Home", descriptionHtml: "<h1>Home</h1>" });
  assert.equal(r.created, false);
  assert.equal(mock.pages.length, 1);
  r = await client.ensurePage("proj1", { name: "Home", descriptionHtml: "<h1>V2</h1>" });
  assert.equal(r.page.description_html, "<h1>V2</h1>");
  assert.equal(mock.calls.filter((c) => c.method === "PATCH").length, 1);
  await client.archivePage("proj1", "p1");
  await client.deletePage("proj1", "p1");
  assert.equal(mock.pages.length, 0);
});

test("PlanePagesClient: login fails clearly without session-id", async () => {
  const client = new PlanePagesClient({
    baseUrl: "http://plane.local",
    workspace: "flexale",
    email: "a@b.c",
    password: "bad",
    fetchImpl: async (url) =>
      new URL(url).pathname === "/auth/get-csrf-token/"
        ? { ok: true, status: 200, headers: { getSetCookie: () => ["csrftoken=x; Path=/"] }, text: async () => '{"csrf_token":"x"}' }
        : { ok: false, status: 302, headers: { getSetCookie: () => [] }, text: async () => "" },
  });
  await assert.rejects(() => client.login(), /session-id/);
});
