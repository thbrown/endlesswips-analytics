// The dashboard page, and the numbers behind it (same URL with ?report).
// The page itself holds no data. The numbers need a Google sign-in.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { signIn, signOut, isSignedIn } = require("./auth.js");
const { buildReport } = require("./report.js");
const { getStore } = require("./store.js");
const sites = require("./sites.json");

const page = fs.readFileSync(path.join(__dirname, "dashboard.html"), "utf8");
const RANGES = [1, 7, 30, 90, 365];

function validTimeZone(tz) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return typeof tz === "string";
  } catch {
    return false;
  }
}

function sendPage(res, { clientId, notice }) {
  const nonce = crypto.randomBytes(16).toString("base64");
  // The accounts.google.com entries are what Google's sign-in button needs
  res.set("Content-Security-Policy", [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' https://accounts.google.com/gsi/client`,
    "style-src 'unsafe-inline' https://accounts.google.com/gsi/style",
    "connect-src 'self' https://accounts.google.com/gsi/",
    "frame-src https://accounts.google.com/gsi/",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join("; "));
  // Google's button has to see which site it is on, so this can't be "no-referrer"
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.set("X-Content-Type-Options", "nosniff");
  res.type("html").send(page.replace("{{NONCE}}", nonce).replace("{{CLIENT_ID}}", clientId).replace("{{NOTICE}}", notice));
}

// local.js passes its own check, so that sign-in can't be turned off by a setting on the deployed function
function createAdmin({ allowed = isSignedIn, clientId = () => process.env.OAUTH_CLIENT_ID, notice = "" } = {}) {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    res.set("X-Robots-Tag", "noindex");
    try {
      if (req.method === "POST" && req.query.signin !== undefined) {
        const cookie = await signIn(req);
        if (!cookie) return res.status(401).send("Not an allowed account");
        res.set("Set-Cookie", cookie);
        return res.status(204).send("");
      }
      if (req.method === "POST" && req.query.signout !== undefined) {
        res.set("Set-Cookie", signOut());
        return res.status(204).send("");
      }
      if (req.method !== "GET") return res.status(405).send("");
      if (req.query.report === undefined) return sendPage(res, { clientId: clientId() || "", notice });
      if (!allowed(req)) return res.status(401).send("Not signed in");

      const days = Number(req.query.days);
      const site = req.query.site || "";
      const tz = req.query.tz;
      if (!RANGES.includes(days) || (site && !Object.hasOwn(sites, site)) || !validTimeZone(tz)) return res.status(400).send("Bad request");
      res.json({ siteNames: Object.keys(sites), ...(await buildReport(getStore(), { days, site, tz })) });
    } catch (e) {
      console.error(e);
      res.status(500).send("Something went wrong. See the function's logs.");
    }
  };
}

module.exports = { createAdmin, admin: createAdmin() };
