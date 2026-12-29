// City lookup from a database file that ships with the function, so no IP address is sent anywhere.
// `npm update @ip-location-db/dbip-city-mmdb` and redeploy to refresh it.
const fs = require("fs");
const net = require("net");
const { Reader } = require("maxmind");

let readers;
function getReaders() {
  if (!readers) {
    const open = (v) => new Reader(fs.readFileSync(require.resolve(`@ip-location-db/dbip-city-mmdb/dbip-city-ipv${v}.mmdb`)));
    readers = { 4: open(4), 6: open(6) };
  }
  return readers;
}

// X-Forwarded-For can list several addresses. The visitor's comes first, so use the first one with a known place.
exports.locate = (forwardedFor) => {
  for (let ip of String(forwardedFor || "").split(",").slice(0, 5)) {
    ip = ip.trim().replace(/^::ffff:(?=\d+\.)/i, "");
    const version = net.isIP(ip);
    if (!version) continue;
    const found = getReaders()[version].get(ip);
    if (found && found.country_code) {
      return { country: found.country_code, region: found.state1 || "", city: found.city || "" };
    }
  }
  return { country: "", region: "", city: "" };
};
