const rawBaseUrl = process.argv[2];

if (!rawBaseUrl) {
  console.error("Usage: node scripts/verify-node-deployment.mjs <base-url>");
  process.exit(2);
}

const baseUrl = rawBaseUrl.replace(/\/+$/, "");

async function getJson(pathname) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    headers: { "cache-control": "no-cache" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`${pathname} returned HTTP ${response.status}`);
  }
  return response.json();
}

const [health, version] = await Promise.all([
  getJson("/health"),
  getJson("/version.php"),
]);

if (health.ok !== true || health.service !== "device-snapshot-node-server") {
  throw new Error("Unexpected health response.");
}
if (version.ok !== true || version.runtime !== "node-passenger") {
  throw new Error("Unexpected version response.");
}
if (!version.features?.webrtc_data_channel || !version.features?.secure_desktop_bridge) {
  throw new Error("Required WebRTC or Secure Desktop capability is missing.");
}

console.log(JSON.stringify({
  ok: true,
  base_url: baseUrl,
  release: health.release,
  runtime: health.runtime,
  devices: health.devices,
  features: version.features,
}, null, 2));
