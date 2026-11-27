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
      this.readyState = 3;
      this.duration = 120;
      this.emit("loadedmetadata");
      this.emit("canplay");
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

function loadPlayer(api = {}) {
  const storage = new Map();
  const sandbox = {
    exports: {},
    module: { exports: {} },
    require: (id) => {
      if (id === "./api") return { api };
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

function playerWithTrack(PlayerClass = Player) {
  const player = new PlayerClass();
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

test("una URL de stream caducada se resuelve de nuevo", async () => {
  let calls = 0;
  const PlayerWithApi = loadPlayer({
    resolveStream: async () => {
      calls += 1;
      return "https://example.invalid/nuevo";
    },
  });
  const player = playerWithTrack(PlayerWithApi);
  player.streamCache.set("VIDEO", {
    url: "https://example.invalid/caducado",
    at: Math.floor(Date.now() / 1000) - 18_001,
  });

  const url = await player.resolve("VIDEO");

  assert.equal(url, "https://example.invalid/nuevo");
  assert.equal(calls, 1);
});

test("forzar reproducción invalida la precarga anterior", async () => {
  const player = playerWithTrack();
  const preload = new FakeAudio();
  player.preloadCache.set("VIDEO", preload);
  player.crossfadeMs = 0;
  player.resolve = async () => "https://example.invalid/audio";
  player.loadLoudness = async () => undefined;
  player.analyzeTransition = async () => undefined;

  await player.playAt(0, true);

  assert.equal(player.preloadCache.has("VIDEO"), false);
  assert.equal(preload.paused, true);
});

test("los alias de canciones se exportan e importan", () => {
  const source = playerWithTrack();
  source.aliases.set("OLD", track);

  const backup = source.exportAliases();
  const restored = playerWithTrack();
  const count = restored.importAliases(backup);

  assert.deepEqual(backup.OLD, track);
  assert.equal(count, 1);
  assert.deepEqual(restored.aliases.get("OLD"), track);
});

test("un alias inválido no altera los alias existentes", () => {
  const player = playerWithTrack();
  player.aliases.set("OLD", track);

  assert.throws(() => player.importAliases({ BROKEN: { id: 1 } }), /Alias de canción no válido/);
  assert.deepEqual(player.aliases.get("OLD"), track);
});

test("la recuperación automática registra resultado, candidatos y duración", async () => {
  const events = [];
  const replacement = { ...track, id: "ALT" };
  const PlayerWithApi = loadPlayer({
    findAlternatives: async () => [{ track: replacement, url: "https://example.invalid/audio" }],
  });
  const player = playerWithTrack(PlayerWithApi);
  player.onAlternativeEvent = (detail) => events.push(detail);

  const result = await player.recoverAlternative(track, 0);

  assert.equal(result, "retry");
  assert.equal(events.length, 1);
  assert.equal(events[0].outcome, "auto");
  assert.equal(events[0].replacementId, "ALT");
  assert.equal(events[0].candidates, 1);
  assert.ok(events[0].durationMs >= 0);
});

test("la selección manual registra la versión elegida", () => {
  const events = [];
  const player = playerWithTrack();
  player.onAlternativeEvent = (detail) => events.push(detail);

  player.useAlternative(track, { track: { ...track, id: "ALT" }, url: "https://example.invalid/audio" });

  assert.equal(events[0].outcome, "selected");
  assert.equal(events[0].replacementId, "ALT");
});
