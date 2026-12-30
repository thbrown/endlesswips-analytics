// Sign-in for the dashboard. Google's button gives the page an ID token, which is checked once and exchanged
// for our own signed cookie, so that you stay signed in for longer than the hour Google's token lasts.
const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");

const SESSION_DAYS = 30;
// Browsers only accept the __Host- prefix on a Secure cookie that belongs to exactly this address
const COOKIE = "__Host-session";
const COOKIE_FLAGS = "Path=/; Secure; HttpOnly; SameSite=Strict";

const client = new OAuth2Client();

function setting(name) {
  if (!process.env[name]) throw new Error(`${name} must be set`);
  return process.env[name];
}

// Checked on every request, so that removing an address signs that person out
function isAllowedEmail(email) {
  const allowed = setting("ALLOWED_EMAILS").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return typeof email === "string" && allowed.includes(email.toLowerCase());
}

const sign = (text) => crypto.createHmac("sha256", setting("SESSION_SECRET")).update(text).digest("base64url");

// The Set-Cookie value for a genuine Google ID token from an allowed person, or null
async function signIn(req) {
  const audience = setting("OAUTH_CLIENT_ID");
  const [scheme, idToken] = String(req.headers.authorization || "").split(" ");
  if (scheme !== "Bearer" || !idToken) return null;
  let user;
  try {
    user = (await client.verifyIdToken({ idToken, audience })).getPayload();
  } catch (e) {
    console.warn("Sign-in refused:", e.message.split("\n")[0].slice(0, 100));
    return null;
  }
  if (!user.email_verified || !isAllowedEmail(user.email)) return null;
  const seconds = SESSION_DAYS * 24 * 60 * 60;
  const session = Buffer.from(JSON.stringify({ email: user.email, expires: Date.now() + seconds * 1000 })).toString("base64url");
  return `${COOKIE}=${session}.${sign(session)}; Max-Age=${seconds}; ${COOKIE_FLAGS}`;
}

const signOut = () => `${COOKIE}=; Max-Age=0; ${COOKIE_FLAGS}`;

function isSignedIn(req) {
  const cookie = String(req.headers.cookie || "").split(/; */).find((c) => c.startsWith(COOKIE + "="));
  if (!cookie) return false;
  const [session, signature = ""] = cookie.slice(COOKIE.length + 1).split(".");
  const expected = Buffer.from(sign(session));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  const { email, expires } = JSON.parse(Buffer.from(session, "base64url").toString("utf8"));
  return expires > Date.now() && isAllowedEmail(email);
}

module.exports = { signIn, signOut, isSignedIn };
