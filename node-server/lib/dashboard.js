const VIEWS = new Set(["devices", "operations", "advanced", "history", "audit"]);

export const ALLOWED_ACTIONS = {
  health_check: "Cek kesehatan",
  system_info: "Info sistem",
  network_interfaces: "Interface jaringan",
  list_log_files: "Daftar file log",
  upload_log_file: "Upload file log",
  run_diagnostic: "Jalankan diagnostic",
  capture_screen: "Ambil snapshot layar",
  mouse_click: "Klik mouse",
  mouse_input: "Input pointer realtime",
  keyboard_input: "Input keyboard",
  keyboard_state: "Input keyboard stateful",
  clipboard_write: "Clipboard: tulis/paste text",
  device_power: "Power/display device",
  agent_restart: "Restart agent",
  file_list: "File manager: daftar file",
  file_pull: "File manager: ambil file",
  file_put: "File manager: kirim file",
  record_session: "Rekam sesi layar",
};

export const PERMISSION_PROFILES = {
  view: "View only",
  control: "Remote control",
  files: "File transfer",
  full: "Full support",
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;",
  })[character]);
}

function jsonPreview(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}

function deviceOptions(devices, selectedId = 0, empty = false) {
  const prefix = empty ? '<option value="">Pilih device</option>' : "";
  return prefix + devices.map((device) => `<option value="${device.id}"${device.id === Number(selectedId) ? " selected" : ""}>${escapeHtml(device.name)}</option>`).join("");
}

function csrfField(csrf) {
  return `<input type="hidden" name="csrf_token" value="${escapeHtml(csrf)}">`;
}

function viewField(view) {
  return `<input type="hidden" name="return_view" value="${escapeHtml(view)}">`;
}

function pagination(view, key, current, totalPages, first, last, total) {
  const numbers = [...new Set([1, current - 2, current - 1, current, current + 1, current + 2, totalPages])]
    .filter((page) => page >= 1 && page <= totalPages)
    .sort((a, b) => a - b);
  let previous = 0;
  const links = numbers.map((page) => {
    const gap = previous && page > previous + 1 ? '<span class="pagination-gap">...</span>' : "";
    previous = page;
    const params = new URLSearchParams({ view, [key]: String(page) });
    return `${gap}<a class="page-link${page === current ? " is-current" : ""}" href="/?${params}"${page === current ? ' aria-current="page"' : ""}>${page}</a>`;
  }).join("");
  const previousLink = current > 1
    ? `<a class="page-link" href="/?${new URLSearchParams({ view, [key]: String(current - 1) })}" aria-label="Halaman sebelumnya">&lsaquo;</a>`
    : "";
  const nextLink = current < totalPages
    ? `<a class="page-link" href="/?${new URLSearchParams({ view, [key]: String(current + 1) })}" aria-label="Halaman berikutnya">&rsaquo;</a>`
    : "";
  return `<nav class="pagination" aria-label="Pagination ${escapeHtml(view)}">
    <span class="pagination-summary">Menampilkan ${first}-${last} dari ${total}</span>
    ${totalPages > 1 ? `<div class="pagination-pages">${previousLink}${links}${nextLink}</div>` : ""}
  </nav>`;
}

function livePanel(model) {
  if (!model.devices.length) return "";
  const options = model.devices.map((device) => `<option value="${device.id}" data-transport-mode="${escapeHtml(device.transportMode || "poll")}">${escapeHtml(device.name)}</option>`).join("");
  return `<section class="panel live-panel" data-live-dashboard data-live-api="/api/live.php" data-webrtc-api="/api/webrtc.php"
    data-csrf-token="${escapeHtml(model.csrf)}" data-capture-interval="650" data-status-interval="500"
    data-idle-status-interval="5000" data-pointer-batch="12" data-pointer-max-events="64"
    data-wheel-pixel-per-line="6" data-wheel-page-lines="24" data-wheel-max-lines="120">
    <div class="panel-heading"><div><h2>Layar Langsung</h2><div class="live-metrics">
      <span class="live-pill" data-live-freshness>Frame -</span><span class="live-pill" data-live-queue>Queue -</span>
      <span class="live-pill" data-live-transport>Adaptive HTTP</span><span class="live-pill" data-live-mode>Idle</span>
    </div></div></div>
    <div class="live-workspace"><div class="live-viewer" data-live-viewer>
      <div class="live-stage" tabindex="0" aria-label="Live remote screen" data-live-stage>
        <img data-live-screen alt="Live screen"><span class="touch-indicator" aria-hidden="true" data-live-touch-indicator></span>
        <div class="live-empty" data-live-empty>Belum ada frame.</div>
      </div>
      <div class="live-viewer-bar"><div class="live-status" data-live-status>Idle</div><div class="live-view-actions" aria-label="Screen view controls">
        <button class="button compact icon-button" type="button" aria-label="Capture frame" title="Capture frame" data-live-refresh><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-13.6 5.7l-1.8-1.8"></path><path d="M4 12A8 8 0 0 1 17.6 6.3l1.8 1.8"></path><path d="M4 18v-4h4"></path><path d="M20 6v4h-4"></path></svg></button>
        <button class="button compact secondary icon-button" type="button" aria-label="Toggle coordinate grid" title="Coordinate grid" aria-pressed="false" data-live-grid><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 4h16v16H4z"></path><path d="M4 12h16"></path><path d="M12 4v16"></path></svg></button>
        <button class="button compact secondary icon-button" type="button" aria-label="Show detailed live status" title="Show detailed live status" aria-pressed="false" data-live-verbose><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 17v-6"></path><path d="M12 7h.01"></path><path d="M4 12a8 8 0 1 0 16 0 8 8 0 0 0-16 0z"></path></svg><span class="sr-only" data-verbose-label>Show detailed live status</span></button>
        <button class="button compact secondary icon-button" type="button" aria-label="Zoom out" title="Zoom out" data-live-zoom-out><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12h14"></path></svg></button>
        <button class="button compact secondary zoom-chip" type="button" aria-label="Reset zoom" title="Reset zoom" data-live-zoom-reset>Fit</button>
        <button class="button compact secondary icon-button" type="button" aria-label="Zoom in" title="Zoom in" data-live-zoom-in><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14"></path><path d="M5 12h14"></path></svg></button>
        <button class="button compact icon-button" type="button" aria-label="Enter focus view" title="Focus view" data-live-fullscreen><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M8 4H4v4"></path><path d="M16 4h4v4"></path><path d="M20 16v4h-4"></path><path d="M4 16v4h4"></path></svg><span class="sr-only" data-button-label>Enter focus view</span></button>
        <button class="button compact danger icon-button" type="button" aria-label="Stop control" title="Stop control" data-live-stop><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M7 7h10v10H7z"></path></svg></button>
      </div></div>
    </div><aside class="live-controls" aria-label="Live session controls">
      <div class="control-cluster"><span class="control-cluster-title">Perangkat</span><div class="select-wrap"><select data-live-device>${options}</select></div></div>
      <div class="control-cluster"><span class="control-cluster-title">Koneksi</span><div class="select-wrap"><select aria-label="Connection method" data-live-transport-select><option value="poll">Polling</option><option value="long-poll">Long poll</option><option value="webrtc">WebRTC</option><option value="auto">Auto</option></select></div><p class="control-help" data-transport-help>Polling: paling kompatibel; agent mengecek perintah secara berkala.</p></div>
      <div class="control-cluster"><span class="control-cluster-title">Respons</span><div class="segmented-control" role="group" aria-label="Live speed"><button class="segment" type="button" data-live-speed="eco">Eco</button><button class="segment" type="button" aria-pressed="true" data-live-speed="flow">Flow</button><button class="segment" type="button" data-live-speed="burst">Burst</button></div></div>
      <div class="control-cluster access-cluster"><span class="control-cluster-title">Izin Kontrol</span>
        <label class="switch-row"><input type="checkbox" role="switch" aria-label="Live screen" data-live-toggle><span>Layar</span></label>
        <label class="switch-row"><input type="checkbox" role="switch" aria-label="Kontrol klik layar" data-control-toggle><span>Mouse</span></label>
        <label class="switch-row"><input type="checkbox" role="switch" aria-label="Input keyboard remote" data-keyboard-toggle><span>Keyboard</span></label>
      </div>
    </aside></div>
  </section>`;
}

function devicesPanel(model) {
  const cards = model.devices.map((device) => {
    const profile = device.permissionProfile || "full";
    return `<article class="device-card" data-device-card data-search="${escapeHtml(`${device.name} ${device.hostname || ""} ${device.tags || ""} ${device.platform || ""}`.toLowerCase())}">
      <form method="post" action="/actions">${csrfField(model.csrf)}${viewField("devices")}<input type="hidden" name="form" value="update_device_settings"><input type="hidden" name="device_id" value="${device.id}">
        <div class="device-card-top"><label class="favorite-toggle"><input type="checkbox" name="favorite" value="1"${device.favorite ? " checked" : ""}><span>Favorite</span></label><span class="profile-badge">${escapeHtml(PERMISSION_PROFILES[profile] || PERMISSION_PROFILES.full)}</span></div>
        <label>Nama<input name="name" value="${escapeHtml(device.name)}" required></label>
        <label>Tags<input name="tags" value="${escapeHtml(device.tags || "")}" placeholder="ops, laptop, lab"></label>
        <label>Permission<select name="permission_profile">${Object.entries(PERMISSION_PROFILES).map(([key, label]) => `<option value="${key}"${profile === key ? " selected" : ""}>${label}</option>`).join("")}</select></label>
        <div class="device-meta"><span>${escapeHtml(device.hostname || "-")}</span><span>${escapeHtml(device.lastSeen || "-")}</span></div>
        <button class="button compact" type="submit">Simpan</button>
      </form></article>`;
  }).join("");
  return `<section id="workspace-devices" class="panel address-panel workspace-panel${model.activeView === "devices" ? " is-active" : ""}" data-workspace-panel="devices"${model.activeView === "devices" ? "" : " hidden"}>
    <div class="panel-heading"><div><h2>Daftar Perangkat</h2><p>Kelola nama, tag, favorit, dan izin akses perangkat.</p></div><label class="compact-label">Search<input type="search" placeholder="Cari nama, host, tag..." data-device-search></label></div>
    <div class="device-cards" data-device-list>${cards || '<p class="muted">Belum ada device enroll.</p>'}</div>
  </section>`;
}

function operationsPanel(model) {
  if (!model.devices.length) return "";
  const latest = model.latestFileList;
  const entries = Array.isArray(latest?.result?.entries) ? latest.result.entries : [];
  const rows = entries.map((entry) => `<form class="file-row" method="post" action="/actions">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="file_download"><input type="hidden" name="device_id" value="${latest.deviceId}"><input type="hidden" name="relative_path" value="${escapeHtml(entry.relativePath || "")}"><span class="file-kind">${entry.isDirectory ? "DIR" : "FILE"}</span><span class="file-name">${escapeHtml(entry.name || "-")}</span><span class="file-size">${entry.isDirectory ? "-" : `${Number(entry.sizeBytes || 0).toLocaleString("id-ID")} B`}</span><button class="button compact secondary" type="submit"${entry.isDirectory ? " disabled" : ""}>Ambil</button></form>`).join("");
  const options = deviceOptions(model.devices, model.devices[0]?.id);
  return `<section id="workspace-operations" class="grid two ops-grid workspace-panel${model.activeView === "operations" ? " is-active" : ""}" data-workspace-panel="operations"${model.activeView === "operations" ? "" : " hidden"}>
    <div class="panel"><div class="panel-heading"><div><h2>File Transfer</h2><p>Browse, download, dan kirim file ke folder allowlist agent.</p></div></div>
      <form method="post" action="/actions">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="file_refresh"><label>Device<select name="device_id">${options}</select></label><label>Remote path<input name="path" value="${escapeHtml(latest?.result?.path || "")}" placeholder="kosong = root transfer"></label><button class="button" type="submit">Refresh File</button></form>
      <div class="file-list"><div class="file-list-head"><strong>${escapeHtml(latest?.deviceName || "Remote files")}</strong><span>${escapeHtml(latest?.result?.path || "root")}</span></div>${rows || '<p class="muted">Klik Refresh File untuk membaca folder transfer device.</p>'}</div>
      <form class="upload-form" method="post" action="/actions" enctype="multipart/form-data">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="file_upload"><label>Device<select name="device_id">${options}</select></label>
        <label><span>File lokal</span><span class="drop-upload" role="button" tabindex="0" data-upload-zone><input class="drop-upload-input" type="file" name="transfer_file" required data-upload-input><span class="drop-upload-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 16V4"></path><path d="M7 9l5-5 5 5"></path><path d="M5 20h14"></path></svg></span><span class="drop-upload-copy"><strong>Drop file di sini</strong><span data-upload-file-name>atau klik untuk pilih file</span></span></span></label>
        <label>Nama tujuan<input name="target_name" placeholder="opsional, default nama file"></label><button class="button" type="submit">Kirim File</button>
      </form>
    </div>
    <div class="panel"><div class="panel-heading"><div><h2>Clipboard & Recording</h2><p>Copy/paste, recording, dan power action eksplisit.</p></div></div>
      <form method="post" action="/actions">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="device_power"><input type="hidden" name="operation" value="restart_chrome_remote_desktop"><label>Device<select name="device_id">${options}</select></label><p>Koneksi Chrome Remote Desktop terputus sementara. Hasil tersedia di Riwayat Tugas.</p><button class="button secondary" type="submit">Restart Chrome Remote Desktop</button></form>
      <form method="post" action="/actions">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="send_clipboard"><label>Device<select name="device_id">${options}</select></label><label>Clipboard text<textarea name="text" rows="4" maxlength="8192" placeholder="Text disalin ke clipboard agent."></textarea></label><label class="switch-row"><input type="checkbox" name="paste_now" value="1" checked><span>Paste ke window aktif</span></label><button class="button" type="submit">Copy/Paste ke Agent</button></form>
      <form method="post" action="/actions">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="record_session"><label>Device<select name="device_id">${options}</select></label><div class="inline-fields"><label>Durasi<input name="duration_seconds" type="number" min="3" max="30" value="10"></label><label>Interval ms<input name="interval_ms" type="number" min="800" max="5000" value="1500"></label></div><button class="button secondary" type="submit">Rekam Sesi</button></form>
      <form method="post" action="/actions">${csrfField(model.csrf)}${viewField("operations")}<input type="hidden" name="form" value="device_power"><label>Device<select name="device_id">${options}</select></label><label>Power action<select name="operation"><option value="quiet_awake">Quiet awake: display off + keep agent alive</option><option value="display_on">Display on</option><option value="display_off">Display off</option><option value="restart_agent">Restart agent</option><option value="restart_device">Restart device</option></select></label><button class="button danger" type="submit">Kirim Power Action</button></form>
    </div>
  </section>`;
}

function advancedPanel(model) {
  const options = deviceOptions(model.devices, 0, true);
  const actionOptions = Object.entries(ALLOWED_ACTIONS).map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`).join("");
  const rows = model.devices.map((device) => `<tr><td data-label="Name">${escapeHtml(device.name)}</td><td data-label="Host">${escapeHtml(device.hostname || "-")}</td><td data-label="Platform">${escapeHtml(device.platform || "-")}</td><td data-label="Last Seen">${escapeHtml(device.lastSeen || "-")}</td><td data-label="Snapshot"><form class="inline-form" method="post" action="/actions">${csrfField(model.csrf)}${viewField("advanced")}<input type="hidden" name="form" value="quick_capture"><input type="hidden" name="device_id" value="${device.id}"><button class="button compact" type="submit">Ambil</button></form></td></tr>`).join("");
  return `<section id="workspace-advanced" class="grid two workspace-panel${model.activeView === "advanced" ? " is-active" : ""}" data-workspace-panel="advanced"${model.activeView === "advanced" ? "" : " hidden"}>
    <div class="panel"><h2>Buat Tugas</h2><form method="post" action="/actions">${csrfField(model.csrf)}${viewField("advanced")}<input type="hidden" name="form" value="create_command"><label>Device<select name="device_id" required>${options}</select></label><label>Aksi<select name="action" required>${actionOptions}</select></label><label>Payload JSON<textarea name="payload_json" rows="6" placeholder='{"name":"node_version"}'></textarea></label><button class="button" type="submit">Tambahkan Tugas</button></form></div>
    <div class="panel"><h2>Devices</h2><div class="table-wrap"><table><thead><tr><th>Name</th><th>Host</th><th>Platform</th><th>Last Seen</th><th>Snapshot</th></tr></thead><tbody>${rows || '<tr><td colspan="5" class="muted no-label">Belum ada device enroll.</td></tr>'}</tbody></table></div></div>
  </section>`;
}

function historyPanel(model) {
  let previewBudget = 4;
  const rows = model.commands.map((command) => {
    const artifact = command.artifact;
    const preview = artifact && artifact.mimeType?.startsWith("image/") && previewBudget-- > 0
      ? `<a class="artifact-preview-link" href="/api/artifact.php?id=${artifact.id}"><img class="artifact-preview" src="/api/artifact.php?id=${artifact.id}" loading="lazy" alt="Preview ${command.id}"></a>` : "";
    const result = command.error || jsonPreview(command.result);
    return `<tr><td data-label="ID">${command.id}</td><td data-label="Device">${escapeHtml(command.deviceName)}</td><td data-label="Aksi"><code>${escapeHtml(command.action)}</code></td><td data-label="Status"><span class="status ${escapeHtml(command.status)}">${escapeHtml(command.status)}</span></td><td data-label="Result">${result ? `<pre>${escapeHtml(result)}</pre>` : '<span class="muted">-</span>'}</td><td data-label="Artifact">${artifact ? `<a href="/api/artifact.php?id=${artifact.id}&download=1">${escapeHtml(artifact.name)}</a>${preview}` : '<span class="muted">-</span>'}</td><td data-label="Dibuat">${escapeHtml(command.createdAt)}</td></tr>`;
  }).join("");
  return `<section id="workspace-history" class="panel workspace-panel${model.activeView === "history" ? " is-active" : ""}" data-workspace-panel="history"${model.activeView === "history" ? "" : " hidden"}><div class="panel-heading"><div><h2>Riwayat Tugas</h2><p>Status, hasil, dan artifact dari perintah yang telah dikirim.</p></div><span class="result-count">${model.history.total.toLocaleString("id-ID")} tugas</span></div><div class="table-wrap"><table><thead><tr><th>ID</th><th>Device</th><th>Aksi</th><th>Status</th><th>Result</th><th>Artifact</th><th>Dibuat</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="muted no-label">Belum ada tugas.</td></tr>'}</tbody></table></div>${pagination("history", "history_page", model.history.page, model.history.pages, model.history.first, model.history.last, model.history.total)}</section>`;
}

function auditPanel(model) {
  const rows = model.auditEvents.map((event) => `<tr><td data-label="Time">${escapeHtml(event.createdAt)}</td><td data-label="Device">${escapeHtml(event.deviceName || "-")}</td><td data-label="Event"><code>${escapeHtml(event.type)}</code></td><td data-label="Details"><pre>${escapeHtml(jsonPreview(event.details))}</pre></td></tr>`).join("");
  return `<section id="workspace-audit" class="panel workspace-panel${model.activeView === "audit" ? " is-active" : ""}" data-workspace-panel="audit"${model.activeView === "audit" ? "" : " hidden"}><div class="panel-heading"><div><h2>Log Audit</h2><p>Jejak aktivitas penting untuk penelusuran dan keamanan.</p></div><span class="result-count">${model.audit.total.toLocaleString("id-ID")} event</span></div><div class="table-wrap"><table><thead><tr><th>Time</th><th>Device</th><th>Event</th><th>Details</th></tr></thead><tbody>${rows || '<tr><td colspan="4" class="muted no-label">Belum ada event.</td></tr>'}</tbody></table></div>${pagination("audit", "audit_page", model.audit.page, model.audit.pages, model.audit.first, model.audit.last, model.audit.total)}</section>`;
}

export function renderDashboard(model) {
  model.activeView = VIEWS.has(model.activeView) ? model.activeView : "devices";
  if (!model.devices.length && model.activeView === "operations") model.activeView = "devices";
  const tabs = [
    ["devices", "Perangkat"],
    ...(model.devices.length ? [["operations", "File & Bantuan"]] : []),
    ["advanced", "Lanjutan"], ["history", "Riwayat Tugas"], ["audit", "Log Audit"],
  ].map(([key, label]) => `<button class="workspace-tab${model.activeView === key ? " is-active" : ""}" type="button" aria-selected="${model.activeView === key}" aria-controls="workspace-${key}" data-workspace-tab="${key}">${label}</button>`).join("");
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="app-release" content="${escapeHtml(model.release)}"><title>Device Snapshot Center</title><link rel="stylesheet" href="/assets/style.css?v=${escapeHtml(model.release)}"><script src="/assets/app.js?v=${escapeHtml(model.release)}" defer></script></head><body><main class="shell" data-csrf-token="${escapeHtml(model.csrf)}">
    <header class="topbar"><div><h1>Device Snapshot Center</h1><p>MauMAM Node backup dengan fitur penuh dan fallback LPP-SP.</p></div><form class="logout-form" method="post" action="/logout">${csrfField(model.csrf)}<button class="button secondary" type="submit">Logout</button></form></header>
    ${model.notice ? `<div class="notice success">${escapeHtml(model.notice)}</div>` : ""}${model.error ? `<div class="notice error">${escapeHtml(model.error)}</div>` : ""}
    <section class="overview-strip" aria-label="Workspace summary"><div class="overview-item"><span>Devices</span><strong>${model.devices.length}</strong></div><div class="overview-item"><span>Active</span><strong>${model.activeDevices}</strong></div><div class="overview-item"><span>Favorites</span><strong>${model.favoriteDevices}</strong></div><div class="overview-item"><span>Queue</span><strong>${model.pendingCommands}</strong></div></section>
    ${livePanel(model)}<nav class="workspace-tabs" aria-label="Menu dashboard" data-workspace-tabs>${tabs}</nav>
    ${devicesPanel(model)}${operationsPanel(model)}${advancedPanel(model)}${historyPanel(model)}${auditPanel(model)}
  </main></body></html>`;
}
