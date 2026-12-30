// Runs both functions on this computer, saving to .local-data instead of a bucket.
//   npm run local            then open http://localhost:8080/ (no sign-in needed)
//   npm run local -- --demo  fills it with made-up visits first
const fs = require("fs");
const http = require("http");
const path = require("path");

process.env.LOCAL_DATA ||= path.join(__dirname, ".local-data");
process.env.ALLOW_LOCALHOST = "1";
const { collect } = require("./index.js");
const { createAdmin } = require("./admin.js");
const admin = createAdmin({
  allowed: () => true,
  clientId: () => "",
  notice: '<div class="demo">Test data on this computer, not real visits</div>',
});
const PORT = Number(process.env.PORT || 8080);

const testPage = `<!doctype html><title>Test page</title><h1>Test page</h1>
<button>Press me</button> <a href="https://example.com/somewhere">Outbound link</a>
<button onclick="history.pushState({}, '', '/teams/1CHDaeMNJlrvWW/games')">Change page</button>
<button data-metrics-toggle></button>
<div style="height:3000px"></div>
<script async src="/m.js" data-site="SITE" data-mode="MODE" data-local></script>`;

async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  // The parts of the Cloud Functions request and response that the two functions use
  req.rawBody = Buffer.concat(chunks);
  req.query = Object.fromEntries(url.searchParams);
  req.headers["x-forwarded-for"] ||= "128.138.129.98"; // somewhere with a known location
  res.set = (k, v) => (res.setHeader(k, v), res);
  res.status = (code) => ((res.statusCode = code), res);
  res.type = () => res.set("Content-Type", "text/html; charset=utf-8");
  res.send = (body) => res.end(body);
  res.json = (body) => res.set("Content-Type", "application/json").end(JSON.stringify(body));

  if (url.pathname === "/collect") return collect(req, res);
  if (url.pathname === "/m.js") {
    const script = fs.readFileSync(path.join(__dirname, "../docs/m.js"), "utf8");
    return res.set("Content-Type", "text/javascript").end(script.replace(/ENDPOINT = ".*?"/, `ENDPOINT = "http://localhost:${PORT}/collect"`));
  }
  if (url.pathname === "/") return admin(req, res);
  res.type().end(testPage.replace("SITE", req.query.site || "endlesswips").replace("MODE", req.query.mode || "FULL"));
}

async function main() {
  if (process.argv.includes("--demo")) await require("./test/demo-data.js").fill(process.env.LOCAL_DATA);
  http.createServer(handler).listen(PORT, () => {
    console.log(`Dashboard:  http://localhost:${PORT}/`);
    console.log(`Test page:  http://localhost:${PORT}/test?site=endlesswips`);
  });
}
main();
