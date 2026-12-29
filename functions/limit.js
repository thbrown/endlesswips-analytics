// Flood protection. Each running copy of a function handles this many requests a second, plus short bursts.
// Anything over that is held for two seconds and then refused. Holding it matters: refused requests are
// billed too, and a held one occupies one of the copy's limited places, so a flood can't be served quickly.
// With --max-instances and --concurrency in ../deploy.sh, this caps what a flood can cost.
function limited(perSecond, handler, { holdMs = 2000, clock = Date.now } = {}) {
  const burst = perSecond * 5;
  let tokens = burst;
  let last = clock();
  return async (req, res) => {
    const now = clock();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * perSecond);
    last = now;
    if (tokens < 1) {
      await new Promise((resolve) => setTimeout(resolve, holdMs));
      return res.status(429).send("Too many requests");
    }
    tokens--;
    return handler(req, res);
  };
}

module.exports = { limited };
