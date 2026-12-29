// Google sign-in, the same way images.endlesswips.com does it: the page gets an ID token from Google and
// sends it with each request, and this checks that it is genuine, meant for this app, and from an allowed address.
const { OAuth2Client } = require("google-auth-library");

const client = new OAuth2Client();

exports.isAllowed = async (req) => {
  const { OAUTH_CLIENT_ID, ALLOWED_EMAILS } = process.env;
  if (!OAUTH_CLIENT_ID || !ALLOWED_EMAILS) throw new Error("OAUTH_CLIENT_ID and ALLOWED_EMAILS must be set");
  const [scheme, idToken] = String(req.headers.authorization || "").split(" ");
  if (scheme !== "Bearer" || !idToken) return false;
  let user;
  try {
    user = (await client.verifyIdToken({ idToken, audience: OAUTH_CLIENT_ID })).getPayload();
  } catch (e) {
    console.warn("Sign-in refused:", e.message.split("\n")[0].slice(0, 100));
    return false;
  }
  const allowed = ALLOWED_EMAILS.split(",").map((email) => email.trim().toLowerCase()).filter(Boolean);
  return Boolean(user.email_verified && user.email && allowed.includes(user.email.toLowerCase()));
};
