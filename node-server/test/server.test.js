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

    await postJson(`${baseUrl}/api/live.php`, {
      action: "capture",
      device_id: enrollment.device_id,
      profile: "burst",
    }, adminHeaders);
    const poll = await postJson(`${baseUrl}/api/poll.php`, {
      agent_version: "1.14.0",
      wait_ms: 0,
    }, agentHeaders);
    assert.equal(poll.command.action, "capture_screen");

    await postJson(`${baseUrl}/api/complete.php`, {
      command_id: poll.command.id,
      status: "succeeded",
      result_json: { test: true },
    }, agentHeaders);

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
