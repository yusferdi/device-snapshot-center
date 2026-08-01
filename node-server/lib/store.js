import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

const EMPTY_STATE = {
  sequence: { device: 0, command: 0, artifact: 0, audit: 0 },
  devices: [],
  commands: [],
  artifacts: [],
  auditEvents: [],
  webRtcSessions: [],
};

export class JsonStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.statePath = path.join(this.root, "state.json");
    this.artifactRoot = path.join(this.root, "artifacts");
    this.state = structuredClone(EMPTY_STATE);
    this.writeChain = Promise.resolve();
  }

  async init() {
    await fsp.mkdir(this.artifactRoot, { recursive: true });
    if (fs.existsSync(this.statePath)) {
      const saved = JSON.parse(await fsp.readFile(this.statePath, "utf8"));
      this.state = {
        ...structuredClone(EMPTY_STATE),
        ...saved,
        sequence: { ...EMPTY_STATE.sequence, ...(saved.sequence || {}) },
      };
    } else {
      await this.persist();
    }
    return this;
  }

  nextId(type) {
    this.state.sequence[type] = Number(this.state.sequence[type] || 0) + 1;
    return this.state.sequence[type];
  }

  async mutate(callback) {
    const result = callback(this.state);
    await this.persist();
    return result;
  }

  async persist() {
    this.writeChain = this.writeChain.then(async () => {
      const temporary = `${this.statePath}.${crypto.randomUUID()}.tmp`;
      await fsp.writeFile(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { mode: 0o600 });
      await fsp.rename(temporary, this.statePath);
    });
    return this.writeChain;
  }

  artifactPath(storageName) {
    const safeName = path.basename(String(storageName || ""));
    return path.join(this.artifactRoot, safeName);
  }
}

export function tokenHash(value) {
  return crypto.createHash("sha256").update(String(value || "")).digest("hex");
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}
