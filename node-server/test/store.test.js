import assert from "node:assert/strict";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { JsonStore, tokenHash } from "../lib/store.js";

test("JsonStore persists mutations atomically", async () => {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "dsc-node-store-"));
  try {
    const store = await new JsonStore(root).init();
    await store.mutate((state) => {
      state.devices.push({ id: store.nextId("device"), name: "Agent 3" });
    });
    const reloaded = await new JsonStore(root).init();
    assert.equal(reloaded.state.devices[0].name, "Agent 3");
    assert.equal(reloaded.state.sequence.device, 1);
  } finally {
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test("tokenHash is stable without storing the plain token", () => {
  assert.equal(tokenHash("secret"), tokenHash("secret"));
  assert.notEqual(tokenHash("secret"), tokenHash("different"));
});
