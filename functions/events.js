// Turns an untrusted batch from a browser into clean rows, one per event.
const MAX_EVENTS = 60; // the tracker sends at most 50 or so
const MAX_AGE_MS = 60 * 60 * 1000;
// The EU, the rest of the EEA, the UK, Switzerland, and territories under the same rules
const EUROPE = new Set(("AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE " +
  "IS LI NO GB CH AX GI GG JE IM GF GP MQ MF RE YT").split(" "));
const HOUR_MS = 60 * 60 * 1000;
const TYPES = new Set(["view", "leave", "event"]);

function str(value, max) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
}

function num(value, max) {
  return typeof value === "number" && value >= 0 ? Math.min(Math.round(value), max) : 0;
}

// Drops the query string, and replaces parts that look like ids or tokens with ":id".
// A site with "pathWords" in sites.json is strict: any part not on its list becomes ":id".
function cleanPath(path, site) {
  const parts = str(path, 500)
    .split(/[?#]/)[0]
    .replace(/\/index\.html$/, "/")
    .replace(/\.html$/, "")
    .split("/")
    .filter(Boolean)
    .map((part) => {
      const isId = site.pathWords ? !site.pathWords.includes(part) : part.length >= 12 && /\d/.test(part) && !part.includes("-");
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(part);
      return isId || isUuid ? ":id" : part;
    });
  return ("/" + parts.join("/")).slice(0, 200);
}

function cleanReferrer(referrer) {
  try {
    const url = new URL(str(referrer, 1000));
    // Android apps show up as android-app://com.example/
    if (!["http:", "https:", "android-app:"].includes(url.protocol)) return ["", ""];
    const host = url.hostname.replace(/^www\./, "").slice(0, 100);
    return [host, (host + url.pathname).replace(/\/$/, "").slice(0, 300)];
  } catch {
    return ["", ""];
  }
}

function parseUserAgent(ua, touchPoints) {
  const iPadAsMac = /Macintosh/.test(ua) && touchPoints > 1;
  const os =
    /iPhone|iPad|iPod/.test(ua) || iPadAsMac ? "iOS"
    : /Android/.test(ua) ? "Android"
    : /Windows/.test(ua) ? "Windows"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Macintosh/.test(ua) ? "macOS"
    : /Linux/.test(ua) ? "Linux"
    : "Other";
  const browser =
    /Edg(e|A|iOS)?\//.test(ua) ? "Edge"
    : /SamsungBrowser/.test(ua) ? "Samsung Internet"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /Firefox\/|FxiOS/.test(ua) ? "Firefox"
    : /Chrome\/|CriOS/.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "Other";
  const device =
    /iPad/.test(ua) || iPadAsMac || (/Android/.test(ua) && !/Mobile/.test(ua)) ? "Tablet"
    : /Mobi|iPhone/.test(ua) ? "Phone"
    : "Computer";
  return { os, browser, device };
}

function toRows(batch, site, { now, userAgent, place }) {
  if (!Array.isArray(batch.e)) return [];
  // The tracker leaves the visit ID out in reduced mode (see tracker/m.js)
  const session = str(batch.sid, 40);
  const reduced = !session || (batch.m !== "FULL" && EUROPE.has(place.country));
  const [source, referrer] = cleanReferrer(batch.r);
  const utm = batch.u && typeof batch.u === "object" ? batch.u : {};

  const shared = {
    site: batch.s,
    visitor: str(batch.v, 40),
    returning: batch.v && batch.n === 0 ? 1 : 0,
    session,
    source,
    referrer,
    utmSource: str(utm.source, 80),
    utmMedium: str(utm.medium, 80),
    utmCampaign: str(utm.campaign, 80),
    ...place,
    language: str(batch.l, 20),
    ...parseUserAgent(userAgent, num(batch.tp, 100)),
    width: num(batch.w, 20000),
    embedded: batch.em ? 1 : 0,
  };

  if (reduced) {
    // Keep only what is needed for totals, and nothing that could tie two page views to one person
    Object.assign(shared, { visitor: "", returning: 0, session: "", referrer: "", region: "", city: "", language: shared.language.split("-")[0], width: 0 });
  }

  const rows = [];
  for (const e of batch.e.slice(0, MAX_EVENTS)) {
    if (!e || !TYPES.has(e.t)) continue;
    const time = now - num(e.a, MAX_AGE_MS);
    const row = {
      ts: new Date(reduced ? Math.floor(time / HOUR_MS) * HOUR_MS : time).toISOString(),
      type: e.t,
      ...shared,
      view: str(e.id, 40),
      path: cleanPath(e.p, site),
    };
    if (e.t === "view") {
      row.loadMs = num(e.load, 600000);
      row.arrived = e.n === 1 ? 1 : 0;
    }
    if (e.t === "leave") {
      row.visibleMs = num(e.ms, 24 * 60 * 60 * 1000);
      row.scroll = num(e.sc, 100);
    }
    if (e.t === "event") {
      row.name = str(e.n, 60);
      // Button text and error messages on a private site can contain people's names.
      row.detail = site.private && ["click", "error"].includes(row.name) ? "" : str(e.d, 300);
      if (!row.name) continue;
    }
    rows.push(row);
  }
  return rows;
}

module.exports = { toRows, cleanPath, cleanReferrer, parseUserAgent };
