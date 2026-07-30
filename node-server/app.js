import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express from "express";
import multer from "multer";
import { JsonStore, randomToken, tokenHash } from "./lib/store.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(ROOT, ".env"), quiet: true });
const PORT = Number(process.env.PORT || 3000);
const DATA_ROOT = process.env.DSC_DATA_ROOT || path.join(ROOT, "data");
const ADMIN_USER = process.env.DSC_ADMIN_USER || "";
const ADMIN_PASSWORD = process.env.DSC_ADMIN_PASSWORD || "";
const ENROLLMENT_CODE = process.env.DSC_ENROLLMENT_CODE || "";
const SESSION_SECRET = process.env.DSC_SESSION_SECRET || "";
const RELEASE = process.env.DSC_RELEASE || "node-development";
const COOKIE_NAME = "dsc_node_session";
const MAX_UPLOAD_BYTES = Math.max(1024 * 1024, Number(process.env.DSC_MAX_UPLOAD_BYTES || 15 * 1024 * 1024));
const store = await new JsonStore(DATA_ROOT).init();
const waiters = new Map();

if (!ADMIN_USER || !ADMIN_PASSWORD || !ENROLLMENT_CODE || !SESSION_SECRET) {
  throw new Error("DSC_ADMIN_USER, DSC_ADMIN_PASSWORD, DSC_ENROLLMENT_CODE, and DSC_SESSION_SECRET are required.");
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "64kb" }));
app.use("/assets", express.static(path.join(ROOT, "public"), {
  immutable: true,
  maxAge: "1h",
}));

function now() {
  return new Date().toISOString();
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function parseCookies(request) {
  return Object.fromEntries(String(request.headers.cookie || "")
    .split(";")
    .map((item) => item.trim().split("="))
    .filter(([key]) => key)
    .map(([key, ...value]) => [key, decodeURIComponent(value.join("="))]));
}

function signSession(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${signature}`;
}

function readSession(request) {
  const value = parseCookies(request)[COOKIE_NAME] || "";
  const [encoded, signature] = value.split(".");
  if (!encoded || !signature) return null;
  const expected = crypto.createHmac("sha256", SESSION_SECRET).update(encoded).digest("base64url");
  if (!safeEqual(signature, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return Number(payload.exp || 0) > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

function requireAdmin(request, response, next) {
  const session = readSession(request);
  if (!session) {
    if (request.path.startsWith("/api/")) {
      return response.status(401).json({ ok: false, error: "Authentication required." });
    }
    return response.redirect("/login");
  }
  request.adminSession = session;
  next();
}

function requireCsrf(request, response, next) {
  const token = request.headers["x-csrf-token"] || request.body?.csrf_token;
  if (!safeEqual(token, request.adminSession?.csrf)) {
    return response.status(403).json({ ok: false, error: "Invalid CSRF token." });
  }
  next();
}

function bearerDevice(request) {
  const token = String(request.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const hash = tokenHash(token);
  return store.state.devices.find((device) => safeEqual(device.tokenHash, hash)) || null;
}

function requireDevice(request, response, next) {
  const device = bearerDevice(request);
  if (!device) return response.status(401).json({ ok: false, error: "Invalid device token." });
  request.device = device;
  next();
}

function notifyDevice(deviceId) {
  for (const resolve of waiters.get(Number(deviceId)) || []) resolve();
  waiters.delete(Number(deviceId));
}

function waitForCommand(deviceId, timeoutMs) {
  return new Promise((resolve) => {
    const id = Number(deviceId);
    const entries = waiters.get(id) || new Set();
    let timer;
    const finish = () => {
      clearTimeout(timer);
      entries.delete(finish);
      if (!entries.size) waiters.delete(id);
      resolve();
    };
    entries.add(finish);
    waiters.set(id, entries);
    timer = setTimeout(finish, timeoutMs);
  });
}

function queueCommand(deviceId, action, payload = {}) {
  const command = {
    id: store.nextId("command"),
    deviceId: Number(deviceId),
    action,
    payload,
    status: "queued",
    createdAt: now(),
    claimedAt: null,
    completedAt: null,
    result: null,
    error: null,
  };
  store.state.commands.push(command);
  store.persist();
  notifyDevice(deviceId);
  return command;
}

function selectedDevice(request) {
  const requested = Number(request.body?.device_id || request.query?.device_id || 0);
  return store.state.devices.find((device) => device.id === requested)
    || store.state.devices[0]
    || null;
}

function latestFrame(deviceId) {
  const command = [...store.state.commands].reverse().find((candidate) =>
    candidate.deviceId === Number(deviceId)
    && candidate.action === "capture_screen"
    && candidate.status === "succeeded"
    && candidate.result?.uploaded?.id
  );
  if (!command) return null;
  const artifact = store.state.artifacts.find((candidate) => candidate.id === Number(command.result.uploaded.id));
  if (!artifact) return null;
  return {
    id: command.id,
    url: `/api/artifact.php?id=${artifact.id}`,
    completed_at: command.completedAt,
    observed_at: command.completedAt,
    screen: command.result?.screen || {},
  };
}

function livePayload(device) {
  if (!device) {
    return {
      ok: true,
      device: null,
      frame: null,
      capabilities: {},
      transport: { requested: "poll", primary: "http-poll", fallback: "http-poll" },
    };
  }
  const ageMs = Date.now() - Date.parse(device.lastSeen || 0);
  const pending = store.state.commands.filter((command) =>
    command.deviceId === device.id && ["queued", "running"].includes(command.status)
  );
  return {
    ok: true,
    device: {
      id: device.id,
      name: device.name,
      online: Number.isFinite(ageMs) && ageMs < 30000,
      last_seen: device.lastSeen,
      last_seen_age_seconds: Number.isFinite(ageMs) ? Math.max(0, ageMs / 1000) : null,
      agent_version: device.agentVersion,
    },
    frame: latestFrame(device.id),
    pending_capture: pending.some((command) => command.action === "capture_screen"),
    pending_click: pending.some((command) => command.action === "mouse_click"),
    pending_pointer: pending.some((command) => command.action === "mouse_input"),
    pending_keyboard: pending.some((command) => command.action === "keyboard_input"),
    pending_keyboard_state: pending.some((command) => command.action === "keyboard_state"),
    capabilities: {
      pointer_input: true,
      keyboard_state: true,
      wheel_input: true,
      webrtc_data: true,
      webrtc_frames: true,
    },
    transport: {
      requested: device.transportMode || "poll",
      primary: device.transportMode === "long-poll" ? "http-long-poll" : "http-poll",
      fallback: "http-poll",
    },
  };
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character]);
}

function dashboardHtml(session) {
  const options = store.state.devices.length
    ? store.state.devices.map((device) =>
      `<option value="${device.id}" data-transport-mode="${escapeHtml(device.transportMode || "poll")}">${escapeHtml(device.name)}</option>`
    ).join("")
    : `<option value="">Belum ada perangkat</option>`;
  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Device Snapshot Center - MauMAM Backup</title><link rel="stylesheet" href="/assets/style.css?v=${escapeHtml(RELEASE)}"></head>
<body><main class="shell">
<header class="topbar"><div><span class="eyebrow">MauMAM Node Backup</span><h1>Device Snapshot Center</h1><p>Server cadangan Agent 3 - release ${escapeHtml(RELEASE)}</p></div>
<form method="post" action="/logout"><button class="button secondary" type="submit">Keluar</button></form></header>
<section class="panel live-panel" data-live-dashboard data-live-api="/api/live.php" data-webrtc-api="/api/webrtc.php"
 data-csrf-token="${escapeHtml(session.csrf)}" data-capture-interval="90" data-status-interval="250"
 data-idle-status-interval="3000" data-pointer-batch="10" data-pointer-max-events="64"
 data-wheel-pixel-per-line="6" data-wheel-page-lines="24" data-wheel-max-lines="120">
 <div class="panel-heading"><div><h2>Layar Langsung</h2><div class="live-metrics">
  <span class="live-pill" data-live-freshness>Frame -</span><span class="live-pill" data-live-queue>Queue -</span>
  <span class="live-pill" data-live-transport>Polling</span><span class="live-pill" data-live-mode>Idle</span>
 </div></div></div>
 <div class="live-workspace"><div class="live-viewer" data-live-viewer>
  <div class="live-stage" tabindex="0" aria-label="Live remote screen" data-live-stage><img data-live-screen alt="Live screen">
   <span class="touch-indicator" aria-hidden="true" data-live-touch-indicator></span><div class="live-empty" data-live-empty>Menunggu Agent 3.</div></div>
  <div class="live-viewer-bar"><div class="live-status" data-live-status>Idle</div><div class="live-view-actions">
   <button class="button compact" type="button" data-live-refresh>Refresh</button>
   <button class="button compact secondary" type="button" data-live-grid aria-pressed="false">Grid</button>
   <button class="button compact secondary" type="button" data-live-verbose aria-pressed="false"><span data-verbose-label>Detail</span></button>
   <button class="button compact secondary" type="button" data-live-zoom-out>-</button>
   <button class="button compact secondary zoom-chip" type="button" data-live-zoom-reset>Fit</button>
   <button class="button compact secondary" type="button" data-live-zoom-in>+</button>
   <button class="button compact" type="button" data-live-fullscreen><span data-button-label>Fokus</span></button>
   <button class="button compact danger" type="button" data-live-stop>Stop</button>
  </div></div></div>
  <aside class="live-controls"><div class="control-cluster"><span class="control-cluster-title">Perangkat</span><div class="select-wrap"><select data-live-device>${options}</select></div></div>
   <div class="control-cluster"><span class="control-cluster-title">Koneksi</span><div class="select-wrap"><select data-live-transport-select>
    <option value="poll">Polling</option><option value="long-poll">Long poll</option><option value="webrtc">WebRTC</option><option value="auto">Auto</option>
   </select></div><p class="control-help" data-transport-help>Polling kompatibel di semua proxy.</p></div>
   <div class="control-cluster"><span class="control-cluster-title">Respons</span><div class="segmented-control">
    <button class="segment" type="button" data-live-speed="eco">Eco</button><button class="segment" type="button" data-live-speed="flow" aria-pressed="true">Flow</button><button class="segment" type="button" data-live-speed="burst">Burst</button>
   </div></div>
   <div class="control-cluster access-cluster"><span class="control-cluster-title">Izin Kontrol</span>
    <label class="switch-row"><input type="checkbox" role="switch" data-live-toggle><span>Layar</span></label>
    <label class="switch-row"><input type="checkbox" role="switch" data-control-toggle><span>Mouse</span></label>
    <label class="switch-row"><input type="checkbox" role="switch" data-keyboard-toggle><span>Keyboard</span></label>
   </div>
  </aside></div>
</section></main><script src="/assets/app.js?v=${escapeHtml(RELEASE)}" defer></script></body></html>`;
}

app.get("/health", (_request, response) => {
  response.json({
    ok: true,
    service: "device-snapshot-node-server",
    release: RELEASE,
    runtime: process.version,
    devices: store.state.devices.length,
    uptime_seconds: Math.round(process.uptime()),
  });
});

app.get("/version.php", (_request, response) => {
  response.json({
    ok: true,
    release: RELEASE,
    runtime: "node-passenger",
    features: {
      node_server: true,
      webrtc_data_channel: true,
      webrtc_direct_frames: true,
      secure_desktop_bridge: true,
      multi_server_failover: true,
    },
  });
});

app.get("/login", (request, response) => {
  if (readSession(request)) return response.redirect("/");
  response.type("html").send(`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Masuk - Device Snapshot Center</title><link rel="stylesheet" href="/assets/style.css"></head><body>
  <main class="auth-shell"><section class="panel auth-panel"><span class="eyebrow">MauMAM Node Backup</span><h1>Device Snapshot Center</h1>
  <form method="post" action="/login"><label>Username<input name="username" autocomplete="username" required></label>
  <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
  <button class="button" type="submit">Masuk</button></form></section></main></body></html>`);
});

app.post("/login", (request, response) => {
  if (!safeEqual(request.body.username, ADMIN_USER) || !safeEqual(request.body.password, ADMIN_PASSWORD)) {
    return response.status(401).type("html").send("Login gagal. <a href=\"/login\">Coba lagi</a>.");
  }
  const session = signSession({
    user: ADMIN_USER,
    csrf: randomToken(24),
    exp: Date.now() + 12 * 60 * 60 * 1000,
  });
  response.cookie(COOKIE_NAME, session, {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    maxAge: 12 * 60 * 60 * 1000,
  });
  response.redirect("/");
});

app.post("/logout", (_request, response) => {
  response.clearCookie(COOKIE_NAME);
  response.redirect("/login");
});

app.get("/", requireAdmin, (request, response) => {
  response.type("html").send(dashboardHtml(request.adminSession));
});

app.post("/api/enroll.php", async (request, response) => {
  if (!safeEqual(request.body.enrollment_code, ENROLLMENT_CODE)) {
    return response.status(403).json({ ok: false, error: "Invalid enrollment code." });
  }
  const uid = String(request.body.device_uid || "");
  if (!uid) return response.status(400).json({ ok: false, error: "device_uid is required." });
  let plainToken = randomToken();
  let device = store.state.devices.find((candidate) => candidate.uid === uid);
  await store.mutate((state) => {
    if (!device) {
      device = {
        id: store.nextId("device"),
        uid,
        name: String(request.body.name || "Agent 3"),
        platform: String(request.body.platform || ""),
        hostname: String(request.body.hostname || ""),
        agentVersion: String(request.body.agent_version || ""),
        tokenHash: tokenHash(plainToken),
        transportMode: "poll",
        createdAt: now(),
        lastSeen: now(),
      };
      state.devices.push(device);
    } else {
      plainToken = randomToken();
      device.tokenHash = tokenHash(plainToken);
      device.name = String(request.body.name || device.name);
      device.agentVersion = String(request.body.agent_version || device.agentVersion);
      device.lastSeen = now();
    }
  });
  response.json({ ok: true, device_id: device.id, device_token: plainToken });
});

app.post("/api/poll.php", requireDevice, async (request, response) => {
  const waitMs = Math.max(0, Math.min(25000, Number(request.body.wait_ms || 0)));
  request.device.lastSeen = now();
  request.device.agentVersion = String(request.body.agent_version || request.device.agentVersion);
  const findCommand = () => store.state.commands.find((command) =>
    command.deviceId === request.device.id && command.status === "queued"
  );
  let command = findCommand();
  if (!command && waitMs > 0) {
    await store.persist();
    await waitForCommand(request.device.id, waitMs);
    command = findCommand();
  }
  if (command) {
    command.status = "running";
    command.claimedAt = now();
  }
  await store.persist();
  const requested = request.device.transportMode || "poll";
  response.json({
    ok: true,
    command: command ? { id: command.id, action: command.action, payload: command.payload } : null,
    poll_after_ms: command ? 0 : 250,
    transport: {
      requested,
      selected: requested === "long-poll" && waitMs > 0 ? "http-long-poll" : "http-poll",
    },
    agent_session: { recovered: 0, discarded_live: 0 },
  });
});

app.post("/api/complete.php", requireDevice, async (request, response) => {
  const command = store.state.commands.find((candidate) =>
    candidate.id === Number(request.body.command_id) && candidate.deviceId === request.device.id
  );
  if (!command || !["queued", "running"].includes(command.status)) {
    return response.status(404).json({ ok: false, error: "Task not found or already completed." });
  }
  command.status = request.body.status === "succeeded" ? "succeeded" : "failed";
  command.result = request.body.result_json || (request.body.result_text ? { text: request.body.result_text } : null);
  command.error = request.body.error_text || null;
  command.completedAt = now();
  await store.persist();
  response.json({ ok: true });
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

app.post("/api/upload.php", requireDevice, upload.single("artifact"), async (request, response) => {
  const command = store.state.commands.find((candidate) =>
    candidate.id === Number(request.body.command_id) && candidate.deviceId === request.device.id
  );
  if (!command || !request.file) return response.status(400).json({ ok: false, error: "Invalid artifact upload." });
  const id = store.nextId("artifact");
  const extension = path.extname(request.file.originalname).slice(0, 12);
  const storageName = `${id}-${randomToken(8)}${extension}`;
  await fsp.writeFile(store.artifactPath(storageName), request.file.buffer, { mode: 0o600 });
  const artifact = {
    id,
    commandId: command.id,
    deviceId: request.device.id,
    name: request.file.originalname,
    mimeType: request.file.mimetype,
    bytes: request.file.size,
    storageName,
    createdAt: now(),
  };
  store.state.artifacts.push(artifact);
  await store.persist();
  response.json({ ok: true, artifact });
});

app.get("/api/artifact-download.php", requireDevice, (request, response) => {
  const command = store.state.commands.find((candidate) =>
    candidate.id === Number(request.query.command_id) && candidate.deviceId === request.device.id
  );
  const artifact = command && store.state.artifacts.find((candidate) =>
    candidate.commandId === command.id && candidate.direction === "to-agent"
  );
  if (!artifact) return response.status(404).json({ ok: false, error: "Artifact not found." });
  response.type(artifact.mimeType).download(store.artifactPath(artifact.storageName), artifact.name);
});

app.get("/api/artifact.php", requireAdmin, (request, response) => {
  const artifact = store.state.artifacts.find((candidate) => candidate.id === Number(request.query.id));
  if (!artifact) return response.status(404).end();
  response.set("Cache-Control", "private, no-store");
  response.type(artifact.mimeType).sendFile(store.artifactPath(artifact.storageName));
});

app.post("/api/live.php", requireAdmin, requireCsrf, async (request, response) => {
  const device = selectedDevice(request);
  if (!device) return response.json(livePayload(null));
  const action = String(request.body.action || "status");
  const payload = { ...request.body };
  delete payload.action;
  delete payload.device_id;
  delete payload.csrf_token;
  if (action === "capture") queueCommand(device.id, "capture_screen", { dedupe: true, profile: payload.profile || "flow" });
  if (action === "click") queueCommand(device.id, "mouse_click", payload);
  if (action === "pointer") queueCommand(device.id, "mouse_input", payload);
  if (action === "key") queueCommand(device.id, payload.kind === "state" ? "keyboard_state" : "keyboard_input", payload);
  if (action === "transport") {
    const mode = ["poll", "long-poll", "webrtc", "auto"].includes(String(payload.mode)) ? String(payload.mode) : "poll";
    device.transportMode = mode;
    await store.persist();
  }
  response.json(livePayload(device));
});

app.post("/api/webrtc.php", async (request, response, next) => {
  if (String(request.body.action || "").startsWith("agent_")) return requireDevice(request, response, next);
  return requireAdmin(request, response, () => requireCsrf(request, response, next));
}, async (request, response) => {
  const action = String(request.body.action || "");
  if (action === "create_offer") {
    const device = store.state.devices.find((candidate) => candidate.id === Number(request.body.device_id));
    if (!device) return response.status(404).json({ ok: false, error: "Device not found." });
    const session = {
      session_uid: randomToken(24),
      deviceId: device.id,
      offer: request.body.offer,
      answer: null,
      status: "offered",
      error: null,
      createdAt: now(),
      updatedAt: now(),
    };
    store.state.webRtcSessions = store.state.webRtcSessions
      .filter((candidate) => candidate.deviceId !== device.id || ["closed", "failed"].includes(candidate.status))
      .slice(-20);
    store.state.webRtcSessions.push(session);
    await store.persist();
    return response.json({ ok: true, session_uid: session.session_uid });
  }
  const session = store.state.webRtcSessions.find((candidate) => candidate.session_uid === request.body.session_uid);
  if (action === "agent_poll") {
    const pending = [...store.state.webRtcSessions].reverse().find((candidate) =>
      candidate.deviceId === request.device.id && candidate.status === "offered"
    );
    return response.json({ ok: true, session: pending ? {
      session_uid: pending.session_uid,
      offer: pending.offer,
    } : null });
  }
  if (!session) return response.status(404).json({ ok: false, error: "WebRTC session not found." });
  if (action === "agent_answer") {
    if (session.deviceId !== request.device.id) return response.status(403).json({ ok: false, error: "Wrong device." });
    session.answer = request.body.answer;
    session.status = "answered";
    session.updatedAt = now();
    await store.persist();
    return response.json({ ok: true });
  }
  if (action === "agent_status") {
    if (session.deviceId !== request.device.id) return response.status(403).json({ ok: false, error: "Wrong device." });
    session.status = String(request.body.status || session.status);
    session.error = request.body.error || null;
    session.updatedAt = now();
    await store.persist();
    return response.json({ ok: true });
  }
  if (action === "get_answer") {
    return response.json({ ok: true, answer: session.answer, status: session.status, error: session.error });
  }
  if (action === "close") {
    session.status = "closed";
    session.updatedAt = now();
    await store.persist();
    return response.json({ ok: true });
  }
  response.status(400).json({ ok: false, error: "Unsupported WebRTC action." });
});

app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(error?.status || 500).json({ ok: false, error: error.message || "Internal server error." });
});

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (IS_MAIN) {
  app.listen(PORT, () => {
    console.log(`Device Snapshot Node server listening on Passenger port ${PORT}, release ${RELEASE}`);
  });
}

export { app, store };
