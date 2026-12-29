// Public endpoint. Takes a batch of events from tracker/m.js and saves it as one new file.
const { isbot } = require("isbot");
const { toRows } = require("./events.js");
const { locate } = require("./geo.js");
const { getStore } = require("./store.js");
const sites = require("./sites.json");

const MAX_BODY = 32 * 1024;

function hostOf(origin) {
  try {
    return new URL(origin).hostname;
  } catch {
    return "";
  }
}

exports.collect = async (req, res) => {
  if (req.method !== "POST") return res.status(405).send("");

  const body = req.rawBody;
  if (!body || body.length > MAX_BODY) return res.status(413).send("");
  let batch;
  try {
    batch = JSON.parse(body.toString("utf8"));
  } catch {
    return res.status(400).send("");
  }

  const site = batch && typeof batch.s === "string" && Object.hasOwn(sites, batch.s) ? sites[batch.s] : null;
  const host = hostOf(req.headers.origin);
  const allowed = site && (site.hosts.includes(host) || (process.env.ALLOW_LOCALHOST && host === "localhost"));
  if (!allowed) return res.status(403).send("");

  const userAgent = req.headers["user-agent"];
  if (!userAgent || isbot(userAgent)) return res.status(204).send("");

  // The IP address is used here to look up a city, and is not saved.
  const rows = toRows(batch, site, { now: Date.now(), userAgent, place: locate(req.headers["x-forwarded-for"]) });
  if (rows.length) {
    try {
      await getStore().save(rows);
    } catch (e) {
      console.error("Could not save events:", e);
      return res.status(500).send("");
    }
  }
  res.status(204).send("");
};
