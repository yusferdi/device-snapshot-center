import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

async function waitForHealth(baseUrl) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Test server did not become healthy.");
}

async function postJson(url, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  assert.equal(response.ok, true, payload.error || `HTTP ${response.status}`);
  return payload;
}

test("browser, agent command, and WebRTC signaling flow", async () => {
  const dataRoot = await mkdtemp(path.join(tmpdir(), "dsc-node-server-"));
  const port = 32000 + Math.floor(Math.random() * 1000);
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["app.js"], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DSC_DATA_ROOT: dataRoot,
      DSC_ADMIN_USER: "operator",
      DSC_ADMIN_PASSWORD: "test-password",
      DSC_ENROLLMENT_CODE: "test-enrollment",
      DSC_SESSION_SECRET: "test-session-secret-with-enough-entropy",
      DSC_RELEASE: "integration-test",
    },
    stdio: "ignore",
  });

  try {
    const health = await waitForHealth(baseUrl);
    assert.equal(health.service, "device-snapshot-node-server");

    const login = await fetch(`${baseUrl}/login`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ username: "operator", password: "test-password" }),
    });
    assert.equal(login.status, 302);
    const cookie = login.headers.get("set-cookie").split(";")[0];

    const dashboard = await fetch(`${baseUrl}/`, { headers: { cookie } });
    assert.equal(dashboard.status, 200);
    const html = await dashboard.text();
    const csrf = html.match(/data-csrf-token="([^"]+)"/)?.[1];
    assert.ok(csrf);

    const enrollment = await postJson(`${baseUrl}/api/enroll.php`, {
      enrollment_code: "test-enrollment",
      device_uid: "agent-3-test",
      name: "Agent 3 Test",
      platform: "win32 test",
      hostname: "test-host",
      agent_version: "1.14.0",
    });
    const agentHeaders = { authorization: `Bearer ${enrollment.device_token}` };
    const adminHeaders = { cookie, "x-csrf-token": csrf };

    const settings = await fetch(`${baseUrl}/actions`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        csrf_token: csrf,
        form: "update_device_settings",
        return_view: "devices",
        device_id: String(enrollment.device_id),
        name: "Agent 3 Updated",
        tags: "backup, test",
        favorite: "1",
        permission_profile: "full",
      }),
    });
    assert.equal(settings.status, 302);

    const fullDashboard = await fetch(`${baseUrl}/?view=advanced`, { headers: { cookie } });
    const fullHtml = await fullDashboard.text();
    for (const label of ["Perangkat", "File & Bantuan", "Lanjutan", "Riwayat Tugas", "Log Audit"]) {
      assert.match(fullHtml, new RegExp(label));
    }
    assert.match(fullHtml, /Agent 3 Updated/);

    await postJson(`${baseUrl}/api/live.php`, {
      action: "capture",
      device_id: enrollment.device_id,
      profile: "burst",
    }, adminHeaders);
    await postJson(`${baseUrl}/api/live.php`, {
      action: "capture",
      device_id: enrollment.device_id,
      profile: "burst",
    }, adminHeaders);
    const poll = await postJson(`${baseUrl}/api/poll.php`, {
      agent_version: "1.14.0",
      agent_boot_id: "boot-a",
      agent_boot_started_at: 1000,
      wait_ms: 0,
    }, agentHeaders);
    assert.equal(poll.command.action, "capture_screen");

    await postJson(`${baseUrl}/api/complete.php`, {
      command_id: poll.command.id,
      status: "succeeded",
      result_json: { test: true },
    }, agentHeaders);

    await postJson(`${baseUrl}/api/live.php`, {
      action: "capture",
      device_id: enrollment.device_id,
      profile: "flow",
    }, adminHeaders);
    const abandonedPoll = await postJson(`${baseUrl}/api/poll.php`, {
      agent_version: "1.14.0",
      agent_boot_id: "boot-a",
      agent_boot_started_at: 1000,
      wait_ms: 0,
    }, agentHeaders);
    assert.equal(abandonedPoll.command.action, "capture_screen");

    const uploadForm = new FormData();
    uploadForm.set("csrf_token", csrf);
    uploadForm.set("form", "file_upload");
    uploadForm.set("return_view", "operations");
    uploadForm.set("device_id", String(enrollment.device_id));
    uploadForm.set("target_name", "hello.txt");
    uploadForm.set("transfer_file", new Blob(["hello agent"], { type: "text/plain" }), "hello.txt");
    const uploadAction = await fetch(`${baseUrl}/actions`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "x-csrf-token": csrf },
      body: uploadForm,
    });
    assert.equal(uploadAction.status, 302);

    const filePoll = await postJson(`${baseUrl}/api/poll.php`, {
      agent_version: "1.14.1",
      agent_boot_id: "boot-b",
      agent_boot_started_at: 2000,
      wait_ms: 0,
    }, agentHeaders);
    assert.equal(filePoll.agent_session.recovered, 0);
    assert.equal(filePoll.agent_session.discarded_live, 1);
    assert.equal(filePoll.command.action, "file_put");
    const download = await fetch(`${baseUrl}/api/artifact-download.php?command_id=${filePoll.command.id}`, {
      headers: agentHeaders,
    });
    assert.equal(download.status, 200);
    assert.equal(await download.text(), "hello agent");

    const history = await fetch(`${baseUrl}/?view=history`, { headers: { cookie } });
    const historyHtml = await history.text();
    assert.match(historyHtml, /Riwayat Tugas/);
    assert.match(historyHtml, /file_put/);
    assert.match(historyHtml, /device_settings_updated/);

    const restartForm = new URLSearchParams({
      csrf_token: csrf, form: "device_power", return_view: "operations",
      device_id: String(enrollment.device_id), operation: "restart_chrome_remote_desktop",
    });
    const restartResponse = await fetch(`${baseUrl}/actions`, {
      method: "POST", redirect: "manual", headers: { cookie }, body: restartForm,
    });
    assert.equal(restartResponse.status, 302);
    assert.equal(new URL(restartResponse.headers.get("location"), baseUrl).searchParams.has("error"), false);
    const restartPoll = await postJson(`${baseUrl}/api/poll.php`, { wait_ms: 0 }, agentHeaders);
    assert.equal(restartPoll.command.action, "device_power");
    assert.equal(restartPoll.command.payload.operation, "restart_chrome_remote_desktop");
    await postJson(`${baseUrl}/api/complete.php`, {
      command_id: restartPoll.command.id, status: "succeeded",
      result_json: { service: "chromoting", status: "Running" },
    }, agentHeaders);
    const deniedCsrf = await fetch(`${baseUrl}/actions`, {
      method: "POST", redirect: "manual", headers: { cookie },
      body: new URLSearchParams({ ...Object.fromEntries(restartForm), csrf_token: "invalid" }),
    });
    assert.equal(deniedCsrf.status, 403);

    const offer = { type: "offer", sdp: "v=0\r\n" };
    const created = await postJson(`${baseUrl}/api/webrtc.php`, {
      action: "create_offer",
      device_id: enrollment.device_id,
      offer,
    }, adminHeaders);
    const pending = await postJson(`${baseUrl}/api/webrtc.php`, {
      action: "agent_poll",
    }, agentHeaders);
    assert.equal(pending.session.session_uid, created.session_uid);
    assert.deepEqual(pending.session.offer, offer);

    const answer = { type: "answer", sdp: "v=0\r\n" };
    await postJson(`${baseUrl}/api/webrtc.php`, {
      action: "agent_answer",
      session_uid: created.session_uid,
      answer,
    }, agentHeaders);
    const answered = await postJson(`${baseUrl}/api/webrtc.php`, {
      action: "get_answer",
      session_uid: created.session_uid,
    }, adminHeaders);
    assert.deepEqual(answered.answer, answer);

    await postJson(`${baseUrl}/api/webrtc.php`, {
      action: "close",
      session_uid: created.session_uid,
    }, adminHeaders);
  } finally {
    child.kill();
    await rm(dataRoot, { recursive: true, force: true });
  }
});
