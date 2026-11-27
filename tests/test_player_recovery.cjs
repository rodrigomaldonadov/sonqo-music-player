const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

class FakeAudio {
  constructor() {
    this.src = "";
    this.error = null;
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.duration = Number.NaN;
    this.readyState = 0;
    this.networkState = 0;
    this.volume = 1;
    this.playbackRate = 1;
    this.failOnLoad = false;
    this.playCalls = 0;
    this.listeners = new Map();
  }

  addEventListener(name, listener) {
    if (!this.listeners.has(name)) this.listeners.set(name, new Set());
    this.listeners.get(name).add(listener);
  }

  removeEventListener(name, listener) {
    this.listeners.get(name)?.delete(listener);
  }

  emit(name) {
    for (const listener of this.listeners.get(name) ?? []) listener();
  }

  load() {
    setTimeout(() => {
      if (this.failOnLoad) {
        this.error = { code: 4, message: "Format error" };
        this.emit("error");
        return;
      }
      this.readyState = 1;
      this.duration = 120;
      this.emit("loadedmetadata");
    }, 0);
  }

  play() {
    this.playCalls += 1;
    this.paused = false;
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }
}

function loadPlayer() {
  const storage = new Map();
  const sandbox = {
    exports: {},
    module: { exports: {} },
    require: (id) => {
      if (id === "./api") return { api: {} };
      throw new Error(`Import inesperado en la prueba: ${id}`);
    },
    Audio: FakeAudio,
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    window: { setTimeout, clearTimeout },
    console,
  };
  sandbox.module.exports = sandbox.exports;
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "player.ts"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(compiled, sandbox, { filename: "player.js" });
  return sandbox.module.exports.Player;
}

const Player = loadPlayer();
const track = {
  id: "VIDEO",
  title: "Canción",
  artist: "Artista",
  duration: "3:00",
  thumbnail: "https://example.invalid/cover.jpg",
};

function playerWithTrack() {
  const player = new Player();
  player.queue = [track];
  player.index = 0;
  player.recoverAttempts = 0;
  player.playSeq = 0;
  player.persist = () => undefined;
  return player;
}

test("un stream renovado que falla deja un error visible", async () => {
  const player = playerWithTrack();
  const recovery = [];
  player.resolve = async () => "https://example.invalid/audio";
  player.onRecovery = (detail) => recovery.push(detail);
  player.audio.failOnLoad = true;

  await player.recoverStream();

  assert.match(player.lastError, /stream renovado tampoco se pudo cargar/i);
  assert.equal(player.recovering, false);
  assert.equal(recovery.at(-1).ok, false);
});

test("reproducir con un error de media re-resuelve la pista actual", () => {
  const player = playerWithTrack();
  player.audio.src = "https://example.invalid/roto";
  player.audio.error = { code: 4, message: "Format error" };
  player.audio.paused = true;
  let retry = null;
  player.playAt = (index, force) => {
    retry = { index, force };
    return Promise.resolve();
  };

  player.toggle();

  assert.deepEqual(retry, { index: 0, force: true });
  assert.equal(player.audio.playCalls, 0);
});
