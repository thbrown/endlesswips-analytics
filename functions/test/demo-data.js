// Made-up visits, for trying the dashboard. Every row goes through the same cleaning as real ones.
const { toRows } = require("../events.js");
const { createStore, folderFiles } = require("../store.js");
const sites = require("../sites.json");

const PLACES = [["US", "Colorado", "Denver"], ["US", "Colorado", "Boulder"], ["US", "Texas", "Austin"], ["DE", "Berlin", "Berlin"], ["GB", "England", "London"], ["BR", "São Paulo", "São Paulo"], ["", "", ""]];
const AGENTS = [
  "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
];
const SITES = {
  endlesswips: { paths: ["/", "/i-bonds", "/lunar-loo", "/kaleidoscope-coloring", "/aoe2-coasters"], events: [["outbound link", "github.com/thbrown"], ["download", "britons.3mf"]] },
  "aoe2-ratings": { paths: ["/", "/empire-wars", "/random-map-history"], events: [["Compared players", ""], ["outbound link", "aoe2insights.com/"]] },
  softball: { paths: ["/", "/teams", "/teams/1CHDaeMNJlrvWW/games/2CHDaeMNJlrvWW/scorer", "/menu/signup"], events: [["click", "secret name"]] },
  "aoe2-random-elo": { paths: ["/aoe2-de-random-elo/"], events: [["click", "Get matches"]] },
  camera: { paths: ["/"], events: [["click", "Start recording"], ["error", "Camera permission denied"]] },
};
const REFERRERS = ["", "", "https://www.google.com/", "https://www.reddit.com/r/aoe2/comments/abc/", "https://endlesswips.com/"];

exports.fill = async (folder, { visits = 260, days = 60, seed = 7, now = Date.now() } = {}) => {
  let state = seed;
  const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() ** 1.5 * list.length)];
  let clock;
  const store = createStore(folderFiles(folder), () => clock);
  for (let i = 0; i < visits; i++) {
    clock = now - Math.floor(random() * days * 86400000);
    const siteId = pick(Object.keys(SITES));
    const site = SITES[siteId];
    const e = [];
    const bounced = random() < 0.35;
    const pages = bounced ? 1 : 1 + Math.floor(random() * 4);
    for (let p = 0; p < pages; p++) {
      const id = `v${i}-${p}`;
      const path = p ? pick(site.paths) : site.paths[Math.floor(random() ** 3 * site.paths.length)];
      const a = 300000 - p * 60000;
      e.push({ t: "view", id, p: path, a, n: p ? 0 : 1, load: 200 + random() * 1500 });
      if (!bounced && random() < 0.4) { const [n, d] = pick(site.events); e.push({ t: "event", id, p: path, a: a - 5000, n, d }); }
      e.push({ t: "leave", id, p: path, a: a - 40000, ms: random() * (bounced ? 9000 : 90000), sc: 30 + random() * 70 });
    }
    const visitor = Math.floor(random() * visits * 0.6);
    const [country, region, city] = PLACES[visitor % PLACES.length];
    const m = siteId === "aoe2-ratings" ? "ALL_REDUCED" : "EU_REDUCED";
    const batch = { s: siteId, m,  v: `person${visitor}`, n: random() < 0.7 ? 1 : 0, sid: `s${i}`, r: pick(REFERRERS), u: {}, l: "en-US", w: 1200, tp: 0, e };
    if (m === "ALL_REDUCED") delete batch.sid;
    await store.save(toRows(batch, sites[siteId], { now: clock, userAgent: AGENTS[visitor % AGENTS.length], place: { country, region, city } }));
  }
};
