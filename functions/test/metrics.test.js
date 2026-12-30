const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { cleanPath, toRows } = require("../events.js");
const { createStore, folderFiles } = require("../store.js");
const { buildReport, startOfDay } = require("../report.js");
const sites = require("../sites.json");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36";
const NOON = Date.parse("2026-03-10T12:00:00Z");
const DAY = 86400000;
const place = { country: "US", region: "Colorado", city: "Denver" };

function batch(session, e, more = {}) {
  return toRows({ s: "endlesswips", v: "me", n: 1, sid: session, e, ...more }, sites.endlesswips, { now: more.now || NOON, userAgent: UA, place });
}
function setup() {
  const files = folderFiles(fs.mkdtempSync(path.join(os.tmpdir(), "metrics-")));
  const at = { now: NOON };
  return { files, at, store: createStore(files, () => at.now) };
}
async function readAll(store, from, to) {
  const rows = [];
  await store.readRows(from, to, (r) => rows.push(r));
  return rows;
}

test("private ids, tokens and query strings never get into a path", () => {
  const softball = sites.softball;
  assert.equal(cleanPath("/account/password-reset/abcdef?x=1", softball), "/account/password-reset/:id");
  assert.equal(cleanPath("/teams/onlyletters/games/2CHDaeMNJlrvWW/scorer", softball), "/teams/:id/games/:id/scorer");
  assert.equal(cleanPath("/baby-costs-diapers-birth-to-potty-trained.html?q=1#x", {}), "/baby-costs-diapers-birth-to-potty-trained");
  assert.equal(cleanPath("/reset/0f8a7c6b5d4e3f2a1b0c", {}), "/reset/:id");
});

test("a finished day is merged once, keeps every row, and is then read from the merged file", async () => {
  const { files, at, store } = setup();
  for (let i = 0; i < 120; i++) await store.save(batch("s" + i, [{ t: "view", id: "p", p: "/" }]));
  assert.equal((await readAll(store, NOON, NOON)).length, 120);
  assert.equal((await files.list("daily/")).length, 0, "today is not merged");

  at.now = NOON + DAY;
  const [a, b] = await Promise.all([readAll(store, NOON, NOON), readAll(store, NOON, NOON)]); // two reports at once
  assert.deepEqual([a.length, b.length], [120, 120]);
  assert.deepEqual(await files.list("raw/"), []);
  assert.deepEqual(await files.list("daily/"), ["daily/2026-03-10.ndjson.gz"]);
});

test("a merge interrupted before its raw files were deleted doesn't count anything twice", async () => {
  const { files, at, store } = setup();
  await store.save(batch("s", [{ t: "view", id: "p", p: "/" }]));
  at.now = NOON + DAY;
  const interrupted = createStore({ ...files, remove: async () => { throw new Error("stopped"); } }, () => at.now);
  await assert.rejects(readAll(interrupted, NOON, NOON));
  assert.equal((await files.list("raw/")).length, 1);
  assert.equal((await readAll(store, NOON, NOON)).length, 1);
  assert.equal((await files.list("raw/")).length, 0);
});

test("the report counts people, visits and views, and uses the final time for each page", async () => {
  const { store } = setup();
  await store.save(batch("one", [
    { t: "view", id: "a", p: "/", a: 60000 }, { t: "leave", id: "a", p: "/", a: 50000, ms: 10000, sc: 40 },
    { t: "leave", id: "a", p: "/", a: 20000, ms: 30000, sc: 90 }, { t: "event", id: "a", p: "/", a: 10000, n: "Export", d: "mp4" },
  ], { r: "https://www.reddit.com/r/x?y=1" }));
  await store.save(batch("two", [{ t: "view", id: "b", p: "/about", a: 0 }], { n: 0 }));
  await store.save(batch("three", [{ t: "view", id: "c", p: "/", a: 0 }], { v: "someone else" }));
  const r = await buildReport(store, { days: 7, site: "", tz: "America/Denver", now: NOON });
  assert.deepEqual({ ...r.totals }, { visitors: 2, returning: 1, visits: 3, reducedVisits: 0, views: 3, bounces: 2, visitMs: 30000, pageMs: 30000, loadMs: 0 });
  assert.equal(r.pages.find((p) => p.path === "/").ms, 30000);
  assert.equal(r.sources.find((s) => s.source === "reddit.com").visitors, 1);
  assert.deepEqual([r.events[0].name, r.events[0].detail, r.series.length], ["Export", "mp4", 7]);
  assert.equal((await buildReport(store, { days: 7, site: "softball", tz: "UTC", now: NOON })).totals.visits, 0);
});

test("bounces and common paths", async () => {
  const { store } = setup();
  const view = (id, p, a) => ({ t: "view", id, p, a });
  const leave = (id, p, ms) => ({ t: "leave", id, p, a: 0, ms, sc: 0 });
  const visits = {
    quick: [view("a", "/", 9000), leave("a", "/", 9000)],
    quickWithError: [view("a", "/", 9000), { t: "event", id: "a", p: "/", n: "error", d: "x" }],
    reader: [view("a", "/", 60000), leave("a", "/", 50000)],
    clicker: [view("a", "/", 3000), { t: "event", id: "a", p: "/", n: "click", d: "x" }],
    // Rows out of order, and a reload of "/" that shouldn't count as a step
    browserOne: [view("c", "/about", 1000), view("a", "/", 3000), view("b", "/", 2000)],
    browserTwo: [view("a", "/", 3000), view("b", "/about", 2000)],
    long: "abcdefg".split("").map((p, i) => view(p, "/" + p, 9000 - i * 1000)),
  };
  for (const [id, e] of Object.entries(visits)) await store.save(batch(id, e, { v: id }));
  const r = await buildReport(store, { days: 7, site: "", tz: "UTC", now: NOON });
  assert.equal(r.totals.bounces, 2);
  assert.deepEqual(r.journeys.map((j) => [j.steps.join(" "), j.longer, j.count]), [["/ /about", false, 2], ["/a /b /c /d /e", true, 1]]);
  const home = r.entries.find((e) => e.path === "/");
  assert.deepEqual([home.count, home.bounces], [6, 2]);
});

test("reduced mode keeps totals and nothing that ties page views to a person", async () => {
  const germany = { country: "DE", region: "Berlin", city: "Berlin" };
  const e = [
    { t: "view", id: "a", p: "/", n: 1, a: 0 }, { t: "leave", id: "a", p: "/", a: 0, ms: 5000, sc: 50 },
    { t: "event", id: "a", p: "/", n: "click", d: "Go", a: 0 }, { t: "view", id: "b", p: "/about", n: 0, a: 0 },
  ];
  const send = (more, where = germany) =>
    toRows({ s: "endlesswips", v: "me", n: 0, sid: "visit", r: "https://www.reddit.com/r/x/", l: "de-DE", w: 1234, e, ...more }, sites.endlesswips, { now: NOON + 754321, userAgent: UA, place: where });
  const secrets = /"me"|"visit"|Berlin|1234|r\/x|de-DE|12:12/;

  assert.doesNotMatch(JSON.stringify(send({ m: "ALL_REDUCED", v: undefined, sid: undefined })), secrets);
  assert.doesNotMatch(JSON.stringify(send({ m: "EU_REDUCED" })), secrets, "the server drops IDs when the browser's guess was wrong");
  assert.doesNotMatch(JSON.stringify(send({})), secrets, "no mode is treated as reduced in Europe");
  assert.equal(send({ m: "EU_REDUCED" }, place)[0].visitor, "me");
  assert.equal(send({ m: "FULL" })[0].visitor, "me");

  const { store } = setup();
  await store.save(send({ m: "ALL_REDUCED", sid: "" }));
  await store.save(batch("full", [{ t: "view", id: "z", p: "/", n: 1, a: 0 }]));
  const r = await buildReport(store, { days: 7, site: "", tz: "UTC", now: NOON + DAY / 4 });
  const { visits, reducedVisits, views, visitors, bounces } = r.totals;
  assert.deepEqual({ visits, reducedVisits, views, visitors, bounces }, { visits: 2, reducedVisits: 1, views: 3, visitors: 1, bounces: 1 });
  assert.equal(r.sources.find((s) => s.source === "reddit.com").count, 1);
  assert.equal(r.countries.find((c) => c.country === "DE").count, 1);
  assert.equal(r.events[0].count, 1);
  assert.equal(r.recent.length, 1);
});

test("days start at midnight in the viewer's time zone, across a clock change", () => {
  assert.equal(new Date(startOfDay(NOON, "America/Denver", 0)).toISOString(), "2026-03-10T06:00:00.000Z");
  assert.equal(new Date(startOfDay(NOON, "America/Denver", 6)).toISOString(), "2026-03-04T07:00:00.000Z"); // clocks changed on March 8
  assert.equal(new Date(startOfDay(Date.parse("2026-12-29T05:00:00Z"), "America/Denver", 0)).toISOString(), "2026-12-28T07:00:00.000Z");
});

test("the collector refuses what it should", async () => {
  process.env.LOCAL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "metrics-"));
  const { collect } = require("../index.js");
  const call = async (fn, req) => {
    const res = { set: () => res, type: () => res, status: (c) => ((res.code = c), res), send: () => res, json: () => res, code: 200 };
    await fn({ method: "GET", query: {}, headers: {}, ...req }, res);
    return res.code;
  };
  const good = { s: "endlesswips", sid: "x", e: [{ t: "view", id: "p", p: "/" }] };
  const post = (body, origin = "https://endlesswips.com", ua = UA) =>
    call(collect, { method: "POST", rawBody: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)), headers: { origin, "user-agent": ua, "x-forwarded-for": "128.138.129.98" } });
  const saved = () => folderFiles(process.env.LOCAL_DATA).list("raw/").then((l) => l.length);
  assert.equal(await post("not json"), 400);
  assert.equal(await post("x".repeat(40000)), 413);
  assert.equal(await post(good, "https://evil.example"), 403);
  assert.equal(await post({ ...good, s: "constructor" }), 403);
  assert.equal(await post(good, undefined, "Googlebot/2.1 (+http://www.google.com/bot.html)"), 204);
  assert.equal(await saved(), 0);
  assert.equal(await post(good), 204);
  assert.equal(await saved(), 1);

});

test("only the owner's genuine, current Google sign-in can read reports", async () => {
  const crypto = require("crypto");
  const { OAuth2Client } = require("google-auth-library");
  const { admin } = require("../admin.js");
  const google = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const stranger = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  // Stands in for downloading Google's public keys. Everything else is the real check.
  OAuth2Client.prototype.getFederatedSignonCertsAsync = async () => ({ certs: { k1: google.publicKey.export({ type: "spki", format: "pem" }) }, format: "PEM" });

  const now = Math.floor(Date.now() / 1000);
  const token = (claims = {}, key = google.privateKey) => {
    const part = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const body = part({ alg: "RS256", kid: "k1" }) + "." + part({ iss: "https://accounts.google.com", aud: "our-app", email: "Me@example.com", email_verified: true, iat: now - 60, exp: now + 3000, ...claims });
    return body + "." + crypto.sign("sha256", Buffer.from(body), key).toString("base64url");
  };
  const call = async (req) => {
    const res = { code: 200, set: (k, v) => ((res[k] = v), res), type: () => res, status: (c) => ((res.code = c), res), send: () => res, json: () => res };
    await admin({ method: "GET", query: { report: "", days: "7", tz: "UTC" }, headers: {}, ...req }, res);
    return res;
  };
  const signIn = (idToken) => call({ method: "POST", query: { signin: "" }, headers: { authorization: "Bearer " + idToken } });
  const report = async (cookie) => (await call({ headers: { cookie } })).code;

  assert.equal((await signIn(token())).code, 500, "refuses everyone when it isn't set up");
  Object.assign(process.env, { OAUTH_CLIENT_ID: "our-app", ALLOWED_EMAILS: "other@example.com, me@example.com", SESSION_SECRET: "s1" });
  const refused = {
    nonsense: "nonsense",
    "someone else": token({ email: "someone@example.com" }),
    "unverified address": token({ email_verified: false }),
    "meant for another app": token({ aud: "another-app" }),
    expired: token({ iat: now - 9000, exp: now - 4000 }),
    forged: token({}, stranger.privateKey),
  };
  for (const [why, idToken] of Object.entries(refused)) {
    const res = await signIn(idToken);
    assert.deepEqual([res.code, res["Set-Cookie"]], [401, undefined], why);
  }

  const setCookie = (await signIn(token()))["Set-Cookie"];
  assert.match(setCookie, /; Secure; HttpOnly; SameSite=Strict$/);
  const cookie = setCookie.split(";")[0];
  assert.equal(await report("other=1; " + cookie), 200);
  assert.equal(await report(undefined), 401);
  assert.equal(await report(cookie.slice(0, -2) + "xx"), 401, "signature changed");
  const changed = Buffer.from(JSON.stringify({ email: "other@example.com", expires: Date.now() + 1e9 })).toString("base64url");
  assert.equal(await report("__Host-session=" + changed + "." + cookie.split(".")[1]), 401, "contents changed");
  assert.equal(await report("__Host-session=" + changed), 401, "no signature");
  assert.equal((await call({ query: {} })).code, 200, "the empty page itself is public");

  const realNow = Date.now;
  Date.now = () => realNow() + 31 * DAY;
  assert.equal(await report(cookie), 401, "ends after 30 days");
  Date.now = realNow;
  process.env.ALLOWED_EMAILS = "other@example.com";
  assert.equal(await report(cookie), 401, "address no longer allowed");
  process.env.ALLOWED_EMAILS = "me@example.com";
  process.env.SESSION_SECRET = "s2";
  assert.equal(await report(cookie), 401, "key changed");
});

test("a flood is held and refused, and normal traffic recovers afterwards", async () => {
  const { limited } = require("../limit.js");
  let now = 0, handled = 0;
  const handler = limited(20, () => handled++, { holdMs: 1, clock: () => now });
  const refused = [];
  const res = { status: (c) => (refused.push(c), res), send: () => res };
  const flood = () => Promise.all(Array.from({ length: 1000 }, () => handler({}, res)));
  await flood();
  assert.deepEqual([handled, refused.length, refused[0]], [100, 900, 429]);
  now = 1000;
  await flood();
  assert.equal(handled, 120);
});
