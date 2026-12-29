// Two Cloud Functions deployed from this one folder (see ../deploy.sh).
// Required lazily so the dashboard doesn't load the location database.
const { limited } = require("./limit.js");

exports.collect = limited(20, (req, res) => require("./collect.js").collect(req, res));
exports.admin = limited(5, (req, res) => require("./admin.js").admin(req, res));
