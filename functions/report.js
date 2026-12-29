// Builds everything the dashboard shows from the saved rows.
const MAX_LIST = 200;
const MAX_VISITS = 100;
const BOUNCE_MS = 10000;
const MAX_JOURNEY = 5;

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

// Groups rows into visits. Rows can arrive in any order.
// Rows from reduced mode have no visit ID, so each of their pages stands alone. One that someone arrived on
// from elsewhere stands in for a visit, which gives fair totals without knowing who anyone is.
function createVisits() {
  const visits = new Map();
  const add = (row) => {
    const key = row.session ? row.site + "|" + row.session : row.site + "|page|" + row.view;
    let visit = visits.get(key);
    if (!visit) visits.set(key, (visit = { info: row, start: row.ts, reduced: !row.session, arrived: false, pages: new Map(), events: [] }));
    if (row.ts < visit.start) {
      visit.start = row.ts;
      visit.info = row;
    }
    if (row.arrived) visit.arrived = true;
    if (row.type === "event") {
      visit.events.push(row);
      return;
    }
    // A page can send several "leave" rows, each with the running total so far.
    let page = visit.pages.get(row.view);
    if (!page) visit.pages.set(row.view, (page = { ts: row.ts, path: row.path, viewed: false, ms: 0, scroll: 0, loadMs: 0 }));
    if (row.type === "view") Object.assign(page, { ts: row.ts, viewed: true, loadMs: row.loadMs });
    else {
      page.ms = Math.max(page.ms, row.visibleMs);
      page.scroll = Math.max(page.scroll, row.scroll);
    }
  };
  return { visits, add };
}

// Null in reduced mode
const visitorOf = (visit) => (visit.reduced ? null : visit.info.site + "|" + (visit.info.visitor || visit.info.session));
const isVisit = (visit) => !visit.reduced || visit.arrived;
const sourceOf = ({ info }) => info.utmSource || info.source || "Direct or unknown";

const timeOf = (visit) => [...visit.pages.values()].reduce((sum, p) => sum + p.ms, 0);

// The pages of a visit in order, without reloads of the same page
function journeyOf(visit) {
  return [...visit.pages.values()]
    .filter((p) => p.viewed)
    .sort((a, b) => (a.ts > b.ts ? 1 : a.ts < b.ts ? -1 : 0))
    .map((p) => p.path)
    .filter((path, i, all) => path !== all[i - 1]);
}

// A bounce saw one page, did nothing on it, and left within 10 seconds. The time limit matters for
// single-page sites, where otherwise everyone who only reads or watches would count as a bounce.
function isBounce(visit) {
  return journeyOf(visit).length <= 1 && !visit.events.some((e) => e.name !== "error") && timeOf(visit) < BOUNCE_MS;
}

// Counts things by key: how many times, and by how many different visitors
function tally() {
  const items = new Map();
  return {
    add(key, visitor, fields, extra) {
      let item = items.get(key);
      if (!item) items.set(key, (item = { ...fields, count: 0, visitors: new Set(), ms: [], scroll: [] }));
      item.count++;
      if (visitor) item.visitors.add(visitor);
      if (extra?.ms) {
        item.ms.push(extra.ms);
        item.scroll.push(extra.scroll);
      }
    },
    list() {
      return [...items.values()]
        .map(({ ms, scroll, visitors, ...item }) => ({ ...item, visitors: visitors.size, ms: median(ms), scroll: median(scroll) }))
        .sort((a, b) => b.count - a.count || b.visitors - a.visitors)
        .slice(0, MAX_LIST);
    },
  };
}

function totals(all) {
  const visitors = new Set();
  const returning = new Set();
  const times = [];
  const loads = [];
  let views = 0;
  let bounces = 0;
  let visits = 0;
  let reducedVisits = 0;
  const pageTimes = [];
  for (const visit of all) {
    if (isVisit(visit)) visits++;
    if (visit.reduced && visit.arrived) reducedVisits++;
    for (const page of visit.pages.values()) {
      if (page.viewed) views++;
      if (page.loadMs) loads.push(page.loadMs);
      if (page.ms) pageTimes.push(page.ms);
    }
    if (visit.reduced) continue; // the rest needs whole visits
    visitors.add(visitorOf(visit));
    if (visit.info.returning) returning.add(visitorOf(visit));
    if (isBounce(visit)) bounces++;
    const ms = timeOf(visit);
    if (ms) times.push(ms);
  }
  return {
    visitors: visitors.size, returning: returning.size, visits, reducedVisits, views, bounces,
    visitMs: median(times), pageMs: median(pageTimes), loadMs: median(loads),
  };
}

// Picks hour, day or week buckets in the viewer's time zone
function createBuckets(from, to, tz) {
  const days = (to - from) / 86400000;
  const unit = days <= 2 ? "hour" : days <= 100 ? "day" : "week";
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  });
  const keyOf = (ms) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, x.value]));
    const day = `${p.year}-${p.month}-${p.day}`;
    if (unit === "hour") return `${day}T${p.hour}`;
    if (unit === "day") return day;
    const date = new Date(day); // UTC midnight, used only for calendar arithmetic
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return date.toISOString().slice(0, 10);
  };
  const buckets = new Map();
  for (let t = from; t <= to; t += 3600000) buckets.set(keyOf(t), { visitors: new Set(), visits: 0, views: 0 });
  buckets.set(keyOf(to), { visitors: new Set(), visits: 0, views: 0 });
  return { unit, buckets, keyOf };
}

// Midnight in a time zone, `daysBack` days ago
function startOfDay(now, tz, daysBack) {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });
  // The local date and time, as if it were UTC
  const localAsUtc = (ms) => {
    const p = Object.fromEntries(format.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  const today = new Date(localAsUtc(now));
  const midnight = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - daysBack);
  // Use the offset of that day, not of now: the clocks may have changed in between
  const guess = midnight - (localAsUtc(midnight) - midnight);
  return midnight - (localAsUtc(guess) - guess);
}

async function buildReport(store, { days, site, tz, now = Date.now() }) {
  const from = startOfDay(now, tz, days - 1);
  // A year before the past year is mostly past the 13 months that data is kept
  const compare = days < 365;
  const previousFrom = compare ? from - (now - from) : from;
  const current = createVisits();
  const previous = createVisits();

  // Files are sorted by arrival time and rows by event time (up to an hour earlier), so read a little extra.
  await store.readRows(previousFrom, now, (row) => {
    const ts = Date.parse(row.ts);
    if (ts >= from && ts <= now) current.add(row);
    else if (ts >= previousFrom && ts < from && (!site || row.site === site)) previous.add(row);
  });

  const everySite = [...current.visits.values()];
  const visits = everySite.filter((v) => !site || v.info.site === site);

  const siteList = tally();
  for (const v of everySite.filter(isVisit)) siteList.add(v.info.site, visitorOf(v), { site: v.info.site });

  const { unit, buckets, keyOf } = createBuckets(from, now, tz);
  const pages = tally(), sources = tally(), referrers = tally(), campaigns = tally(), countries = tally(), cities = tally();
  const devices = tally(), browsers = tally(), systems = tally(), languages = tally(), events = tally(), errors = tally();
  const journeys = tally(), entries = tally();
  const entryBounces = new Map();

  for (const visit of visits) {
    const { info } = visit;
    const who = visitorOf(visit);
    const bucket = buckets.get(keyOf(Date.parse(visit.start)));
    if (who) bucket.visitors.add(who);
    if (isVisit(visit)) bucket.visits++;
    for (const page of visit.pages.values()) {
      if (!page.viewed) continue;
      bucket.views++;
      pages.add(info.site + page.path, who, { site: info.site, path: page.path }, page);
    }
    for (const e of visit.events) {
      if (e.name === "error") errors.add(info.site + e.detail, who, { site: info.site, detail: e.detail });
      else events.add([info.site, e.name, e.detail].join("|"), who, { site: info.site, name: e.name, detail: e.detail });
    }
    if (!isVisit(visit)) continue;
    const journey = visit.reduced ? [] : journeyOf(visit);
    if (journey.length) {
      const entry = info.site + journey[0];
      entries.add(entry, who, { site: info.site, path: journey[0], key: entry });
      if (isBounce(visit)) entryBounces.set(entry, (entryBounces.get(entry) || 0) + 1);
    }
    if (journey.length > 1) {
      const steps = journey.slice(0, MAX_JOURNEY);
      const longer = journey.length > MAX_JOURNEY;
      journeys.add(JSON.stringify([info.site, steps, longer]), who, { site: info.site, steps, longer });
    }
    sources.add(sourceOf(visit), who, { source: sourceOf(visit) });
    if (info.referrer) referrers.add(info.referrer, who, { referrer: info.referrer });
    if (info.utmCampaign || info.utmMedium) {
      const campaign = [info.utmSource, info.utmMedium, info.utmCampaign].filter(Boolean).join(" / ");
      campaigns.add(campaign, who, { campaign });
    }
    countries.add(info.country, who, { country: info.country });
    if (info.city) cities.add([info.country, info.region, info.city].join("|"), who, { country: info.country, region: info.region, city: info.city });
    devices.add(info.device, who, { name: info.device });
    browsers.add(info.browser, who, { name: info.browser });
    systems.add(info.os, who, { name: info.os });
    languages.add(info.language, who, { language: info.language });
  }

  const recent = visits
    .filter((v) => !v.reduced)
    .sort((a, b) => (a.start < b.start ? 1 : -1))
    .slice(0, MAX_VISITS)
    .map((visit) => {
      const { info } = visit;
      const steps = [
        ...[...visit.pages.values()].filter((p) => p.viewed).map((p) => ({ ts: p.ts, path: p.path, ms: p.ms, scroll: p.scroll })),
        ...visit.events.map((e) => ({ ts: e.ts, name: e.name, detail: e.detail })),
      ].sort((a, b) => (a.ts > b.ts ? 1 : a.ts < b.ts ? -1 : 0));
      return {
        start: visit.start, site: info.site, returning: info.returning, source: sourceOf(visit), referrer: info.referrer,
        country: info.country, region: info.region, city: info.city, device: info.device, browser: info.browser, os: info.os,
        embedded: info.embedded, visitor: info.visitor.slice(0, 6),
        ms: timeOf(visit),
        steps: steps.slice(0, 60), hiddenSteps: Math.max(0, steps.length - 60),
      };
    });

  return {
    from: new Date(from).toISOString(), to: new Date(now).toISOString(), unit,
    totals: totals(visits), previous: compare ? totals([...previous.visits.values()]) : null,
    series: [...buckets].map(([key, b]) => ({ key, visitors: b.visitors.size, visits: b.visits, views: b.views })),
    sites: siteList.list(), pages: pages.list(), sources: sources.list(), referrers: referrers.list(), campaigns: campaigns.list(),
    countries: countries.list(), cities: cities.list(), devices: devices.list(), browsers: browsers.list(), systems: systems.list(),
    languages: languages.list(), events: events.list(), errors: errors.list(),
    journeys: journeys.list(), entries: entries.list().map(({ key, ...e }) => ({ ...e, bounces: entryBounces.get(key) || 0 })), recent,
  };
}

module.exports = { buildReport, startOfDay };
