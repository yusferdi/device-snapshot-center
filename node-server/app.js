import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import express from "express";
import multer from "multer";
import { ALLOWED_ACTIONS, PERMISSION_PROFILES, renderDashboard } from "./lib/dashboard.js";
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
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use((_request, response, next) => {
  response.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  next();
});
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "64kb" }));
app.use("/assets", express.static(path.join(ROOT, "public"), {
  immutable: true,
  maxAge: "1h",
}));

function now() {
  return new Date().toISOString();
}

function requestQuery(request) {
  if (request?.query && typeof request.query === "object") return request.query;
  const originalUrl = String(request?.originalUrl || request?.url || "");
  const queryIndex = originalUrl.indexOf("?");
  if (queryIndex < 0) return {};
  return Object.fromEntries(new URLSearchParams(originalUrl.slice(queryIndex + 1)));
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
  if (payload?.dedupe) {
    const pending = store.state.commands.find((command) =>
      command.deviceId === Number(deviceId)
      && command.action === action
      && ["queued", "running"].includes(command.status)
    );
    if (pending) return pending;
  }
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

function auditEvent(deviceId, commandId, type, details = {}) {
  const event = {
    id: store.nextId("audit"),
    deviceId: deviceId ? Number(deviceId) : null,
    commandId: commandId ? Number(commandId) : null,
    type: String(type),
    details,
    createdAt: now(),
  };
  store.state.auditEvents.push(event);
  store.persist();
  return event;
}

function claimAgentBoot(device, body) {
  const bootId = String(body.agent_boot_id || "").replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
  const bootStartedAt = Math.max(0, Number(body.agent_boot_started_at || 0));
  if (!bootId || !bootStartedAt || device.agentBootId === bootId) {
    return { accepted: true, changed: false, recovered: 0, discarded_live: 0 };
  }
  if (!device.agentBootId) {
    device.agentBootId = bootId;
    device.agentBootStartedAt = bootStartedAt;
    return { accepted: true, changed: true, recovered: 0, discarded_live: 0 };
  }
  const lastSeenAgeMs = Date.now() - Date.parse(device.lastSeen || 0);
  if (Number(device.agentBootStartedAt || 0) > bootStartedAt && Number.isFinite(lastSeenAgeMs) && lastSeenAgeMs <= 60000) {
    return { accepted: false, changed: false, recovered: 0, discarded_live: 0 };
  }

  const ephemeral = new Set(["mouse_input", "keyboard_state"]);
  let recovered = 0;
  let discardedLive = 0;
  for (const command of store.state.commands) {
    if (command.deviceId !== device.id || !["queued", "running"].includes(command.status)) continue;
    const isDiscardedLive = ephemeral.has(command.action)
      || (command.action === "capture_screen" && command.payload?.dedupe);
    if (command.status === "queued" && !isDiscardedLive) continue;
    command.status = "failed";
    command.error = isDiscardedLive
      ? "Live input discarded after agent restart"
      : "Agent restarted before command completed";
    command.completedAt = now();
    if (isDiscardedLive) discardedLive += 1;
    else recovered += 1;
  }
  device.agentBootId = bootId;
  device.agentBootStartedAt = bootStartedAt;
  if (recovered || discardedLive) {
    auditEvent(device.id, null, "agent_boot_recovered", {
      recovered_commands: recovered,
      discarded_live_commands: discardedLive,
    });
  }
  return { accepted: true, changed: true, recovered, discarded_live: discardedLive };
}

function deviceActionAllowed(device, action) {
  const base = ["health_check", "system_info", "network_interfaces", "list_log_files", "upload_log_file", "run_diagnostic", "capture_screen"];
  const groups = {
    view: base,
    control: [...base, "mouse_click", "mouse_input", "keyboard_input", "keyboard_state", "clipboard_write", "record_session"],
    files: [...base, "file_list", "file_pull", "file_put"],
    full: Object.keys(ALLOWED_ACTIONS),
  };
  return (groups[device.permissionProfile || "full"] || groups.full).includes(action);
}

function requireExistingDevice(deviceId) {
  const device = store.state.devices.find((candidate) => candidate.id === Number(deviceId));
  if (!device) throw new Error("Device tidak ditemukan.");
  return device;
}

function queueAdminCommand(deviceId, action, payload = {}) {
  const device = requireExistingDevice(deviceId);
  if (!Object.hasOwn(ALLOWED_ACTIONS, action)) throw new Error("Action tidak valid.");
  if (!deviceActionAllowed(device, action)) throw new Error("Permission profile device tidak mengizinkan action ini.");
  const command = queueCommand(device.id, action, payload);
  auditEvent(device.id, command.id, "command_queued", { action });
  return command;
}

function selectedDevice(request) {
  const requested = Number(request.body?.device_id || requestQuery(request).device_id || 0);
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
  const startedAt = Date.now();
  if (!device) {
    return {
      ok: true,
      device: null,
      frame: null,
      capabilities: {},
      transport: { requested: "poll", primary: "http-poll", fallback: "http-poll" },
      performance: { server_ms: Date.now() - startedAt },
    };
  }
  const ageMs = Date.now() - Date.parse(device.lastSeen || 0);
  const pending = store.state.commands.filter((command) =>
    command.deviceId === device.id && ["queued", "running"].includes(command.status)
  );
  const canControl = ["control", "full"].includes(device.permissionProfile || "full");
  return {
    ok: true,
    device: {
      id: device.id,
      name: device.name,
      hostname: device.hostname,
      platform: device.platform,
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
    pending_clipboard: pending.some((command) => command.action === "clipboard_write"),
    capabilities: {
      pointer_input: canControl,
      keyboard_state: canControl,
      wheel_input: canControl,
      webrtc_data: true,
      webrtc_frames: true,
    },
    transport: {
      requested: device.transportMode || "poll",
      primary: device.transportMode === "long-poll" ? "http-long-poll" : "http-poll",
      fallback: "http-poll",
      available: ["poll", "long-poll", "webrtc", "auto"],
      live_profile: device.liveProfile || "flow",
    },
    performance: { server_ms: Date.now() - startedAt },
  };
}

function pageSlice(items, requestedPage, pageSize) {
  const total = items.length;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(pages, Number(requestedPage || 1)));
  const offset = (page - 1) * pageSize;
  const entries = items.slice(offset, offset + pageSize);
  return {
    entries, total, pages, page,
    first: total ? offset + 1 : 0,
    last: Math.min(total, offset + entries.length),
  };
}

function dashboardModel(request) {
  const query = requestQuery(request);
  const devices = [...store.state.devices].sort((left, right) => String(right.lastSeen || "").localeCompare(String(left.lastSeen || "")));
  const commandPage = pageSlice([...store.state.commands].reverse(), query.history_page, 20);
  const auditPage = pageSlice([...(store.state.auditEvents || [])].reverse(), query.audit_page, 25);
  const deviceById = new Map(devices.map((device) => [device.id, device]));
  const artifactsByCommand = new Map(store.state.artifacts.map((artifact) => [artifact.commandId, artifact]));
  const commands = commandPage.entries.map((command) => ({
    ...command,
    deviceName: deviceById.get(command.deviceId)?.name || `Device ${command.deviceId}`,
    artifact: artifactsByCommand.get(command.id) || null,
  }));
  const auditEvents = auditPage.entries.map((event) => ({
    ...event,
    deviceName: event.deviceId ? deviceById.get(event.deviceId)?.name : null,
  }));
  const latestFileList = [...store.state.commands].reverse().find((command) =>
    command.action === "file_list" && command.status === "succeeded"
  );
  const nowMs = Date.now();
  return {
    csrf: request.adminSession.csrf,
    release: RELEASE,
    activeView: String(query.view || "devices"),
    notice: String(query.notice || "").slice(0, 300),
    error: String(query.error || "").slice(0, 500),
    devices,
    activeDevices: devices.filter((device) => nowMs - Date.parse(device.lastSeen || 0) <= 60000).length,
    favoriteDevices: devices.filter((device) => device.favorite).length,
    pendingCommands: store.state.commands.filter((command) => ["queued", "running"].includes(command.status)).length,
    commands,
    history: commandPage,
    auditEvents,
    audit: auditPage,
    latestFileList: latestFileList ? {
      ...latestFileList,
      deviceName: deviceById.get(latestFileList.deviceId)?.name || "Remote files",
    } : null,
  };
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
      full_dashboard: true,
      file_transfer: true,
      command_history: true,
      audit_log: true,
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

app.post("/logout", requireAdmin, requireCsrf, (_request, response) => {
  response.clearCookie(COOKIE_NAME);
  response.redirect("/login");
});

app.get("/", requireAdmin, (request, response) => {
  response.type("html").send(renderDashboard(dashboardModel(request)));
});

function actionRedirect(response, view, notice = "", error = "") {
  const parameters = new URLSearchParams({ view: String(view || "devices") });
  if (notice) parameters.set("notice", notice);
  if (error) parameters.set("error", error);
  response.redirect(`/?${parameters}`);
}

function safeFileName(value) {
  const name = path.basename(String(value || "").replaceAll("\\", "/"))
    .replace(/[^a-zA-Z0-9._ ()-]/g, "_")
    .replace(/^[. ]+|[. ]+$/g, "")
    .slice(0, 180);
  return name || "artifact.bin";
}

app.post("/actions", requireAdmin, upload.single("transfer_file"), requireCsrf, async (request, response) => {
  const form = String(request.body.form || "");
  const view = String(request.body.return_view || "devices");
  let message = "Tugas diproses.";
  try {
    const deviceId = Number(request.body.device_id || 0);
    if (form === "update_device_settings") {
      const device = requireExistingDevice(deviceId);
      const name = String(request.body.name || "").trim().slice(0, 190);
      const profile = String(request.body.permission_profile || "full");
      if (!name) throw new Error("Nama device wajib diisi.");
      if (!Object.hasOwn(PERMISSION_PROFILES, profile)) throw new Error("Permission profile tidak valid.");
      device.name = name;
      device.tags = String(request.body.tags || "").trim().slice(0, 255);
      device.favorite = request.body.favorite === "1";
      device.permissionProfile = profile;
      auditEvent(device.id, null, "device_settings_updated", { profile, tags: device.tags });
      message = "Device diperbarui.";
    } else if (form === "file_refresh") {
      queueAdminCommand(deviceId, "file_list", { path: String(request.body.path || "").trim().slice(0, 240) });
      message = "Daftar file diminta.";
    } else if (form === "file_download") {
      const relativePath = String(request.body.relative_path || "").trim().slice(0, 240);
      if (!relativePath) throw new Error("Relative path wajib diisi.");
      queueAdminCommand(deviceId, "file_pull", { relativePath });
      message = "Download remote diminta.";
    } else if (form === "file_upload") {
      if (!request.file?.buffer?.length) throw new Error("Pilih file untuk dikirim.");
      const targetName = safeFileName(request.body.target_name || request.file.originalname);
      const device = requireExistingDevice(deviceId);
      if (!deviceActionAllowed(device, "file_put")) throw new Error("Permission profile device tidak mengizinkan action ini.");
      const artifactId = store.nextId("artifact");
      const artifact = {
        id: artifactId, commandId: null, deviceId,
        direction: "to-agent", name: safeFileName(request.file.originalname),
        mimeType: String(request.file.mimetype || "application/octet-stream"),
        bytes: request.file.size, storageName: `${artifactId}-${randomToken(8)}${path.extname(request.file.originalname).slice(0, 12)}`,
        createdAt: now(),
      };
      await fsp.writeFile(store.artifactPath(artifact.storageName), request.file.buffer, { mode: 0o600 });
      const command = queueAdminCommand(device.id, "file_put", { targetName });
      artifact.commandId = command.id;
      store.state.artifacts.push(artifact);
      auditEvent(deviceId, command.id, "admin_artifact_uploaded", { name: artifact.name, bytes: artifact.bytes });
      message = "Upload ke device diminta.";
    } else if (form === "send_clipboard") {
      const text = String(request.body.text || "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
      if (!text.trim()) throw new Error("Clipboard text wajib diisi.");
      if (Buffer.byteLength(text) > 8192 || text.includes("\0")) throw new Error("Clipboard text tidak valid atau lebih dari 8 KB.");
      const paste = request.body.paste_now === "1";
      queueAdminCommand(deviceId, "clipboard_write", { text, paste });
      message = paste ? "Clipboard diperbarui dan paste diminta." : "Clipboard agent diperbarui.";
    } else if (form === "record_session") {
      const durationSeconds = Math.max(3, Math.min(30, Number(request.body.duration_seconds || 10)));
      const intervalMs = Math.max(800, Math.min(5000, Number(request.body.interval_ms || 1500)));
      queueAdminCommand(deviceId, "record_session", { durationSeconds, intervalMs });
      message = "Recording session diminta.";
    } else if (form === "device_power") {
      const operation = String(request.body.operation || "");
      const allowed = new Set(["quiet_awake", "display_off", "display_on", "restart_device", "restart_agent", "restart_chrome_remote_desktop"]);
      if (!allowed.has(operation)) throw new Error("Operasi power tidak valid.");
      if (operation === "restart_agent") {
        queueAdminCommand(deviceId, "agent_restart", { reason: "requested_from_dashboard" });
      } else {
        queueAdminCommand(deviceId, "device_power", { operation, delaySeconds: operation === "restart_device" ? 5 : 0 });
      }
      message = `${operation.replaceAll("_", " ")} diminta.`;
    } else if (form === "create_command") {
      const action = String(request.body.action || "");
      const text = String(request.body.payload_json || "").trim();
      let payload = {};
      if (text) {
        payload = JSON.parse(text);
        if (!payload || Array.isArray(payload) || typeof payload !== "object") throw new Error("Payload JSON harus object.");
      }
      queueAdminCommand(deviceId, action, payload);
      message = "Tugas dibuat.";
    } else if (form === "quick_capture") {
      queueAdminCommand(deviceId, "capture_screen", { timeoutMs: 15000 });
      message = "Snapshot layar diminta.";
    } else {
      throw new Error("Form action tidak dikenali.");
    }
    await store.persist();
    actionRedirect(response, view, message);
  } catch (error) {
    actionRedirect(response, view, "", error.message || "Action gagal.");
  }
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
        liveProfile: "flow",
        favorite: false,
        tags: "",
        permissionProfile: "full",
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
  auditEvent(device.id, null, "device_enrolled", { uid, name: device.name, agentVersion: device.agentVersion });
  response.json({ ok: true, device_id: device.id, device_token: plainToken });
});

app.post("/api/poll.php", requireDevice, async (request, response) => {
  const waitMs = Math.max(0, Math.min(25000, Number(request.body.wait_ms || 0)));
  const agentSession = claimAgentBoot(request.device, request.body);
  if (!agentSession.accepted) {
    return response.status(409).json({ ok: false, error: "Agent process was superseded by a newer boot" });
  }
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
    agent_session: agentSession,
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
  if (!["capture_screen", "mouse_input", "keyboard_state"].includes(command.action)) {
    auditEvent(command.deviceId, command.id, "command_completed", { action: command.action, status: command.status });
  }
  response.json({ ok: true });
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
    direction: "from-agent",
    createdAt: now(),
  };
  store.state.artifacts.push(artifact);
  await store.persist();
  response.json({ ok: true, artifact });
});

app.get("/api/artifact-download.php", requireDevice, (request, response) => {
  const query = requestQuery(request);
  const command = store.state.commands.find((candidate) =>
    candidate.id === Number(query.command_id) && candidate.deviceId === request.device.id
  );
  const artifact = command && store.state.artifacts.find((candidate) =>
    candidate.commandId === command.id && candidate.direction === "to-agent"
  );
  if (!artifact) return response.status(404).json({ ok: false, error: "Artifact not found." });
  response.type(artifact.mimeType).download(store.artifactPath(artifact.storageName), artifact.name);
});

app.get("/api/artifact.php", requireAdmin, (request, response) => {
  const query = requestQuery(request);
  const artifact = store.state.artifacts.find((candidate) => candidate.id === Number(query.id));
  if (!artifact) return response.status(404).end();
  response.set("Cache-Control", "private, no-store");
  if (query.download === "1") {
    return response.type(artifact.mimeType).download(store.artifactPath(artifact.storageName), artifact.name);
  }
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
  const actionMap = {
    capture: "capture_screen",
    click: "mouse_click",
    pointer: "mouse_input",
    key: payload.kind === "state" ? "keyboard_state" : "keyboard_input",
  };
  if (actionMap[action] && !deviceActionAllowed(device, actionMap[action])) {
    return response.status(403).json({ ok: false, error: "Permission profile device tidak mengizinkan kontrol ini." });
  }
  if (action === "capture") queueCommand(device.id, "capture_screen", { dedupe: true, profile: payload.profile || "flow" });
  if (action === "click") queueCommand(device.id, "mouse_click", payload);
  if (action === "pointer") queueCommand(device.id, "mouse_input", payload);
  if (action === "key") queueCommand(device.id, payload.kind === "state" ? "keyboard_state" : "keyboard_input", payload);
  if (action === "transport") {
    const mode = ["poll", "long-poll", "webrtc", "auto"].includes(String(payload.mode)) ? String(payload.mode) : "poll";
    device.transportMode = mode;
    await store.persist();
    auditEvent(device.id, null, "transport_changed", { mode });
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

export { app, requestQuery, store };
