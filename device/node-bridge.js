"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const maxAPI = require("max-api");
const { validateCommand } = require("./validator");

const PORT = Number(process.env.LUMA_BRIDGE_PORT || 17878);
const HOST = "127.0.0.1";
const APP_DIR = path.join(os.homedir(), "Library", "Application Support", "LumaLiveBridge");
const LOG_FILE = path.join(APP_DIR, "audit.jsonl");
const pending = new Map();

let latestState = null;
let latestAt = 0;
let stateEpoch = 0;
let stateFlight = null;
const STATE_CACHE_MS = 550;
const STATE_TIMEOUT_MS = 8000;

function invalidateState() { stateEpoch++; latestAt = 0; }
function recordState(value) {
  if (!value || typeof value.isPlaying !== "boolean" || !Array.isArray(value.tracks) || !Array.isArray(value.scenes)) throw new Error("Ableton returned incomplete state");
  latestState = value;
  latestAt = Date.now();
  return value;
}

fs.mkdirSync(APP_DIR, { recursive: true });

function writeAudit(event, payload = {}) {
  const record = { at: new Date().toISOString(), event, payload };
  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(record) + "\n");
  } catch (_) {}
}

function sendToMax(command, timeoutMs = 8000) {
  const requestId = crypto.randomUUID();
  const packet = { requestId, command };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error("Ableton did not answer in time"));
    }, timeoutMs);

    pending.set(requestId, { resolve, reject, timer });
    try { maxAPI.outlet("command_json", JSON.stringify(packet)); }
    catch (error) { clearTimeout(timer); pending.delete(requestId); reject(error); }
  });
}

async function refreshState() {
  if (latestState && latestAt && Date.now() - latestAt < STATE_CACHE_MS) return latestState;
  if (stateFlight) {
    const flight = stateFlight;
    try { await flight.promise; }
    catch (error) { if (flight.epoch === stateEpoch) throw error; }
    if (flight.epoch === stateEpoch && latestAt) return latestState;
    return refreshState();
  }
  const epoch = stateEpoch;
  const flight = { epoch, promise: null };
  flight.promise = sendToMax({ type: "get_state", args: {} }, STATE_TIMEOUT_MS)
    .then(result => {
      if (epoch === stateEpoch) recordState(result.state);
    })
    .catch(error => {
      writeAudit("state_refresh_failed", { error: error.message });
      throw error;
    })
    .finally(() => { if (stateFlight === flight) stateFlight = null; });
  stateFlight = flight;
  await flight.promise;
  if (epoch !== stateEpoch) return refreshState();
  return latestState;
}

maxAPI.addHandler("result_json", (payload) => {
  try {
    const result = typeof payload === "string" ? JSON.parse(payload) : payload;
    const slot = result && pending.get(result.requestId);
    if (!slot) return;

    clearTimeout(slot.timer);
    pending.delete(result.requestId);

    if (result.ok) slot.resolve(result);
    else slot.reject(new Error(result.error || "Ableton command failed"));
  } catch (error) {
    maxAPI.post("Luma Live bridge result parse error: " + error.message);
  }
});

maxAPI.addHandler("state_json", (payload) => {
  try {
    recordState(typeof payload === "string" ? JSON.parse(payload) : payload);
  } catch (error) {
    maxAPI.post("Luma Live bridge state parse error: " + error.message);
  }
});

function json(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "http://127.0.0.1:7878"
  });
  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 65536) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://" + HOST + ":" + PORT);

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "http://127.0.0.1:7878",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS"
    });
    return res.end();
  }

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      return json(res, 200, {
        ok: true,
        product: "luma-live-ableton-adapter",
        host: HOST,
        port: PORT
      });
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      const state = await refreshState();
      return json(res, 200, { ok: true, state });
    }

    if (req.method === "POST" && url.pathname === "/api/direct") {
      const body = await readJson(req);
      const command = validateCommand(body.command);
      invalidateState();
      const result = await sendToMax(command, command.type === "sync_cue_points" ? 15000 : 8000);
      invalidateState();
      if (result.state) recordState(result.state);

      // Acknowledgement is authoritative. A later state read may fail; never
      // report an already-applied transport command as failed or replay it.
      // The desktop/LAN endpoint fetches fresh state separately.
      writeAudit("command_applied", { command });
      return json(res, 200, {
        ok: true,
        result,
        state: latestAt ? latestState : null
      });
    }

    return json(res, 404, { ok: false, error: "Not found" });
  } catch (error) {
    writeAudit("bridge_error", { path: url.pathname, error: error.message });
    const status = url.pathname === "/api/state" ? 503 : /did not answer in time/.test(error.message) ? 504 : 400;
    return json(res, status, { ok: false, error: error.message });
  }
});

server.listen(PORT, HOST, () => {
  maxAPI.post("Luma Live Ableton adapter: http://" + HOST + ":" + PORT);
  // Informational messages belong in the Max console, not LiveAPI.
  writeAudit("bridge_started", { host: HOST, port: PORT });
  setTimeout(() => refreshState().catch(() => {}), 600);
});

server.on("error", (error) => {
  maxAPI.post("Luma Live Ableton adapter failed: " + error.message);
  // Error already reported to console and audit log.
  writeAudit("bridge_server_error", { error: error.message });
});

process.on("SIGTERM", () => server.close());
process.on("SIGINT", () => server.close());
