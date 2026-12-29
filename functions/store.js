// Storage layout (all days are UTC):
//   raw/2026-12-28/<random>-<time>.ndjson   one file per batch, written once and never edited, so any
//                                           number of writers can run at once. Random comes first because
//                                           Cloud Storage spreads load by name, and times would all cluster.
//   daily/2026-12-28.ndjson.gz              the same rows, merged into one file per finished day
//
// Merging happens the first time a report is read after a day ends. It keeps reports quick and cheap,
// and nothing is lost if nobody looks for a year.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { gzipSync, gunzipSync } = require("zlib");

const DAY_MS = 24 * 60 * 60 * 1000;
// Wait this long after midnight before merging a day. A write that started before midnight has long
// finished by then (the collect function times out after 30 seconds).
const MERGE_DELAY_MS = 10 * 60 * 1000;
const PARALLEL = 50;

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

async function eachParallel(items, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
}

function bucketFiles(bucketName) {
  const { Storage } = require("@google-cloud/storage");
  const bucket = new Storage().bucket(bucketName);
  return {
    async list(prefix) {
      const [files] = await bucket.getFiles({ prefix, fields: "items(name),nextPageToken" });
      return files.map((f) => f.name);
    },
    // Undefined if the file doesn't exist
    async read(name) {
      try {
        return (await bucket.file(name).download({ decompress: false }))[0];
      } catch (e) {
        if (e.code === 404) return undefined;
        throw e;
      }
    },
    // Never overwrites. False if the file already exists.
    async create(name, data, day) {
      try {
        await bucket.file(name).save(data, {
          resumable: false,
          // deploy.sh has the bucket delete merged files 13 months after this date, however late they were merged
          ...(day && { metadata: { customTime: new Date(day).toISOString() } }),
          contentType: name.endsWith(".gz") ? "application/gzip" : "application/x-ndjson",
          preconditionOpts: { ifGenerationMatch: 0 },
        });
        return true;
      } catch (e) {
        if (e.code === 412) return false;
        throw e;
      }
    },
    remove: (name) => bucket.file(name).delete({ ignoreNotFound: true }),
  };
}

// The same operations on a local folder, for `npm run local` and the tests
function folderFiles(root) {
  const full = (name) => path.join(root, name);
  return {
    async list(prefix) {
      if (!fs.existsSync(full(prefix))) return [];
      return fs
        .readdirSync(full(prefix), { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => path.relative(root, path.join(f.parentPath, f.name)))
        .sort();
    },
    async read(name) {
      return fs.existsSync(full(name)) ? fs.readFileSync(full(name)) : undefined;
    },
    async create(name, data) {
      fs.mkdirSync(path.dirname(full(name)), { recursive: true });
      try {
        fs.writeFileSync(full(name), data, { flag: "wx" });
        return true;
      } catch (e) {
        if (e.code === "EEXIST") return false;
        throw e;
      }
    },
    async remove(name) {
      fs.rmSync(full(name), { force: true });
    },
  };
}

function parseRows(buffer) {
  return buffer.toString("utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function createStore(files, clock = Date.now) {
  async function save(rows) {
    const now = clock();
    const name = `raw/${dayOf(now)}/${crypto.randomBytes(6).toString("hex")}-${now}.ndjson`;
    const created = await files.create(name, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
    if (!created) throw new Error(`${name} already exists`);
  }

  async function readRaw(names) {
    const parts = new Array(names.length);
    await eachParallel(names, async (name, i) => {
      parts[i] = await files.read(name);
    });
    return parts;
  }

  // Merges one finished day. Safe to interrupt or to run twice at once: the raw files are only deleted
  // after the merged file exists, and only one merged file can ever be created for a day.
  async function mergeDay(day, rawNames, alreadyMerged) {
    if (!alreadyMerged) {
      const parts = await readRaw(rawNames);
      // A missing part means another request just merged this day and is deleting the raw files.
      if (!parts.includes(undefined)) await files.create(`daily/${day}.ndjson.gz`, gzipSync(Buffer.concat(parts)), day);
      else if (!(await files.read(`daily/${day}.ndjson.gz`))) throw new Error(`Raw files for ${day} disappeared`);
    }
    await eachParallel(rawNames, files.remove);
  }

  // Calls onRow for every row received between two times
  async function readRows(fromMs, toMs, onRow) {
    const rawByDay = new Map();
    // List raw before daily: a day merged in between then shows up in at least one of the lists.
    for (const name of await files.list("raw/")) {
      const day = name.split("/")[1];
      if (!rawByDay.has(day)) rawByDay.set(day, []);
      rawByDay.get(day).push(name);
    }
    const daily = new Set((await files.list("daily/")).map((name) => name.slice("daily/".length, -".ndjson.gz".length)));

    for (const [day, names] of rawByDay) {
      const finished = clock() > Date.parse(day) + DAY_MS + MERGE_DELAY_MS;
      if (!finished) continue;
      await mergeDay(day, names, daily.has(day));
      daily.add(day);
      rawByDay.delete(day);
    }

    const inRange = (day) => day >= dayOf(fromMs) && day <= dayOf(toMs);
    await eachParallel([...daily].filter(inRange).sort(), async (day) => {
      parseRows(gunzipSync(await files.read(`daily/${day}.ndjson.gz`))).forEach(onRow);
    });
    for (const [day, names] of rawByDay) {
      if (inRange(day)) (await readRaw(names)).forEach((part) => part && parseRows(part).forEach(onRow));
    }
  }

  return { save, readRows };
}

let store;
function getStore() {
  if (!store) {
    if (process.env.BUCKET) store = createStore(bucketFiles(process.env.BUCKET));
    else if (process.env.LOCAL_DATA) store = createStore(folderFiles(process.env.LOCAL_DATA));
    else throw new Error("BUCKET is not set");
  }
  return store;
}

module.exports = { getStore, createStore, folderFiles, bucketFiles };
