const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const sourceRoot = path.join(root, "src");

function listFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(fullPath) : [fullPath];
  });
}

const featureFiles = listFiles(path.join(sourceRoot, "background", "features"))
  .filter((file) => file.endsWith(".ts"));

for (const file of featureFiles) {
  const source = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(
    source,
    /\bchrome\.(?!runtime\.Port)/,
    `${path.relative(root, file)} must receive Chrome capabilities through a port`
  );
  assert.doesNotMatch(
    source,
    /(?<!googleClient\.)\bfetch\s*\(/,
    `${path.relative(root, file)} must receive network capabilities through a port`
  );
  assert.doesNotMatch(
    source,
    /from\s+["'][^"']*infrastructure\//,
    `${path.relative(root, file)} must not depend on infrastructure`
  );
  for (const match of source.matchAll(/from\s+["'](\.\.\/(?!\.)[^"']+)["']/g)) {
    assert.match(
      match[1],
      /\/index\.js$/,
      `${path.relative(root, file)} must use another feature's public facade`
    );
  }
  for (const match of source.matchAll(/from\s+["']([^"']*features\/[^"']+)["']/g)) {
    assert.match(
      match[1],
      /\/index\.js$/,
      `${path.relative(root, file)} must use another feature's public facade`
    );
  }
}

const entrySource = fs.readFileSync(
  path.join(sourceRoot, "background", "service-worker.ts"),
  "utf8"
);
assert.match(entrySource, /createApplication\(\)/);
assert.match(entrySource, /createRuntimeMessageHandler/);
assert.doesNotMatch(entrySource, /createContactService|createMisrouteService|createGoogleClient/);

const containerSource = fs.readFileSync(
  path.join(sourceRoot, "background", "application", "container.ts"),
  "utf8"
);
assert.match(containerSource, /createContactService/);
assert.match(containerSource, /createIncidentBatchService/);
assert.match(containerSource, /createMisrouteService/);
assert.match(containerSource, /createWeightArchiveService/);

const protocolSource = fs.readFileSync(path.join(sourceRoot, "shared", "protocol.ts"), "utf8");
assert.match(protocolSource, /export type RuntimeRequest/);
assert.match(protocolSource, /export type IncidentBatchEvent/);

const panelSource = fs.readFileSync(path.join(root, "content-script.js"), "utf8");
assert.match(panelSource, /panelPlatform\.createPanelState\(\)/);
assert.match(panelSource, /runtimeClient\.sendMessage/);
assert.doesNotMatch(panelSource, /chrome\.runtime/);

const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const panelEntry = manifest.content_scripts.find((entry) => entry.js.includes("content-script.js"));
assert.deepEqual(panelEntry.js, [
  "panel-shortcut.js",
  "dist/content/panel-bootstrap.js",
  "content-script.js"
]);
assert.ok(fs.existsSync(path.join(root, "dist", "content", "panel-bootstrap.js")));

console.log("architecture tests: OK");
