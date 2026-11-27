const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ts = require("typescript");

class FakeAudio {
  constructor(src = "") {
    this.src = src;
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
    this.failSinkId = "";
    this.sinkId = "";
    this.sinkCalls = [];
    this.playCalls = 0;
    this.listeners = new Map();
  }

  setSinkId(id) {
    this.sinkCalls.push(id);
    if (this.failSinkId === id) {
      const error = new Error(`Blocked sink ${id}`);
      error.name = "NotAllowedError";
      return Promise.reject(error);
    }
    this.sinkId = id;
    return Promise.resolve();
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
      this.error = null;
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

function transpile(source) {
  return ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
}

function loadPlayerModule(api = {}) {
  const storage = new Map();
  let uuid = 0;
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
    performance,
    crypto: { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` },
    console,
  };
  sandbox.module.exports = sandbox.exports;
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "player.ts"), "utf8");
  vm.runInNewContext(transpile(source), sandbox, { filename: "player.js" });
  return { Player: sandbox.module.exports.Player, storage, EQ_BANDS: sandbox.module.exports.EQ_BANDS };
}

function loadPlayer(api = {}) {
  return loadPlayerModule(api).Player;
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

function baseState(extra = {}) {
  return { queue: [], currentIndex: -1, volume: 0.8, ...extra };
}

function loadCovers(ImageClass) {
  class FakeImage {
    constructor() {
      this.complete = false;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.onload = null;
      this.onerror = null;
      this.crossOrigin = "";
      this.referrerPolicy = "";
      this.src = "";
    }

    set src(value) {
      this._src = value;
      setTimeout(() => {
        if (!value) return;
        this.complete = true;
        this.naturalWidth = 640;
        this.naturalHeight = 640;
        this.onload?.();
      }, 0);
    }

    get src() {
      return this._src;
    }
  }
  class FakeCustomEvent {
    constructor(type) { this.type = type; }
  }
  const sandbox = {
    exports: {},
    module: { exports: {} },
    require: (id) => { throw new Error(`Import inesperado en portadas: ${id}`); },
    Image: ImageClass ?? FakeImage,
    CustomEvent: FakeCustomEvent,
    window: { devicePixelRatio: 1, setTimeout, clearTimeout, dispatchEvent: () => true },
    console,
  };
  sandbox.module.exports = sandbox.exports;
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "covers.ts"), "utf8");
  vm.runInNewContext(transpile(source), sandbox, { filename: "covers.js" });
  return sandbox.module.exports;
}

function loadApi(invoke) {
  const sandbox = {
    exports: {},
    module: { exports: {} },
    require: (id) => {
      if (id === "@tauri-apps/api/core") return { invoke };
      throw new Error(`Import inesperado en API: ${id}`);
    },
  };
  sandbox.module.exports = sandbox.exports;
  const source = fs.readFileSync(path.join(__dirname, "..", "src", "api.ts"), "utf8");
  vm.runInNewContext(transpile(source), sandbox, { filename: "api.js" });
  return sandbox.module.exports.api;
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

test("una alternativa única se aplica sin abrir el selector", async () => {
  const replacement = { ...track, id: "ALT" };
  const PlayerWithApi = loadPlayer({
    findAlternatives: async () => [{ track: replacement, url: "https://example.invalid/audio" }],
  });
  const player = playerWithTrack(PlayerWithApi);
  let prompted = false;
  player.onAlternatives = () => { prompted = true; };

  const result = await player.recoverAlternative(track, 0);

  assert.equal(result, "retry");
  assert.equal(player.current.id, "ALT");
  assert.equal(prompted, false);
});

test("una única edición del mismo álbum se elige automáticamente", async () => {
  const original = { ...track, album: "Álbum original" };
  const sameAlbum = { ...track, id: "SAME", album: "Álbum original" };
  const otherAlbum = { ...track, id: "OTHER", album: "Otra edición" };
  const PlayerWithApi = loadPlayer({
    findAlternatives: async () => [
      { track: otherAlbum, url: "https://example.invalid/other" },
      { track: sameAlbum, url: "https://example.invalid/same" },
    ],
  });
  const player = playerWithTrack(PlayerWithApi);
  player.queue = [original];

  const result = await player.recoverAlternative(original, 0);

  assert.equal(result, "retry");
  assert.equal(player.current.id, "SAME");
});

test("varias ediciones sin álbum abren el selector", async () => {
  const alternatives = [
    { track: { ...track, id: "ONE" }, url: "https://example.invalid/one" },
    { track: { ...track, id: "TWO" }, url: "https://example.invalid/two" },
  ];
  const PlayerWithApi = loadPlayer({ findAlternatives: async () => alternatives });
  const player = playerWithTrack(PlayerWithApi);
  let prompt = null;
  player.onAlternatives = (detail) => { prompt = detail; };

  const result = await player.recoverAlternative(track, 0);

  assert.equal(result, "handled");
  assert.equal(prompt.alternatives.length, 2);
  assert.match(player.lastError, /varias versiones/i);
});

test("una búsqueda cancelada no sustituye la canción", async () => {
  let finishSearch;
  const search = new Promise((resolve) => { finishSearch = resolve; });
  const PlayerWithApi = loadPlayer({ findAlternatives: () => search });
  const player = playerWithTrack(PlayerWithApi);

  const pending = player.recoverAlternative(track, 0);
  player.playSeq += 1;
  finishSearch([{ track: { ...track, id: "ALT" }, url: "https://example.invalid/audio" }]);
  const result = await pending;

  assert.equal(result, "none");
  assert.equal(player.current.id, "VIDEO");
  assert.equal(player.aliases.size, 0);
});

test("la caché de streams conserva como máximo 50 entradas y desaloja la más antigua", async () => {
  const PlayerWithApi = loadPlayer({ resolveStream: async (id) => `https://example.invalid/${id}` });
  const player = playerWithTrack(PlayerWithApi);

  for (let index = 0; index < 50; index += 1) await player.resolve(`ID-${index}`);
  assert.equal(player.streamCache.size, 50);
  await player.resolve("ID-0");
  await player.resolve("ID-50");

  assert.equal(player.streamCache.size, 50);
  assert.equal(player.streamCache.has("ID-1"), false);
  assert.equal(player.streamCache.has("ID-0"), true);
  assert.equal(player.streamCache.has("ID-50"), true);
});

test("persistir nunca incluye URLs firmadas de stream", () => {
  const saved = [];
  const PlayerWithApi = loadPlayer({ saveState: async (state) => { saved.push(state); } });
  const player = playerWithTrack(PlayerWithApi);
  player.persist = PlayerWithApi.prototype.persist;
  player.setStreamCache("VIDEO", "https://example.invalid/audio?signature=secret");

  player.persist();

  assert.equal(Object.hasOwn(saved.at(-1), "streamCache"), false);
  assert.doesNotMatch(JSON.stringify(saved.at(-1)), /signature=secret/);
});

test("al iniciar se ignora y purga la streamCache antigua", async () => {
  const saved = [];
  const PlayerWithApi = loadPlayer({
    getState: async () => baseState({ streamCache: { VIDEO: { url: "https://example.invalid/old?signature=secret", at: Math.floor(Date.now() / 1000) } } }),
    saveState: async (state) => { saved.push(state); },
  });
  const player = new PlayerWithApi();

  await player.init();

  assert.equal(player.streamCache.size, 0);
  assert.equal(Object.hasOwn(saved.at(-1), "streamCache"), false);
});

test("los alias importados se limitan a 500 y se persisten acotados", () => {
  const { Player: PlayerWithStorage, storage } = loadPlayerModule();
  const player = playerWithTrack(PlayerWithStorage);
  const raw = {};
  for (let index = 0; index < 505; index += 1) raw[`OLD-${index}`] = { ...track, id: `ALT-${index}` };

  assert.equal(player.importAliases(raw), 505);
  assert.equal(player.aliases.size, 500);
  assert.equal(player.aliases.has("OLD-0"), false);
  assert.equal(player.aliases.has("OLD-504"), true);
  assert.equal(Object.keys(JSON.parse(storage.get("ytm.trackAliases.v1"))).length, 500);
});

test("las portadas limitan imágenes y URLs a 80 y permiten borrar la caché", async () => {
  const covers = loadCovers();
  for (let index = 0; index < 85; index += 1) {
    covers.getCoverUrl({ ...track, id: `VIDEO-${index}`, thumbnail: `https://i.ytimg.com/vi/VIDEO-${index}/hqdefault.jpg` }, 64);
  }
  await new Promise((resolve) => setTimeout(resolve, 30));

  const stats = covers.getCoverCacheStats();
  assert.ok(stats.images <= 80);
  assert.ok(stats.urls <= 80);
  assert.ok(stats.pending <= 80);
  covers.clearCoverCaches();
  assert.deepEqual(JSON.parse(JSON.stringify(covers.getCoverCacheStats())), { images: 0, urls: 0, palettes: 0, pending: 0 });
});

test("una carga de portada pendiente no repuebla la caché después de borrarla", async () => {
  const covers = loadCovers();
  covers.getCoverUrl(track, 64);
  covers.clearCoverCaches();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(JSON.parse(JSON.stringify(covers.getCoverCacheStats())), { images: 0, urls: 0, palettes: 0, pending: 0 });
});

test("las cargas de portadas se limitan a 4 simultáneas y no repiten una URL en vuelo", async () => {
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const created = [];
  let active = 0;
  let maxActive = 0;
  class GatedImage {
    constructor() {
      this.complete = false;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.onload = null;
      this.onerror = null;
      this._src = "";
      created.push(this);
    }

    set src(value) {
      this._src = value;
      active += 1;
      maxActive = Math.max(maxActive, active);
      this.release = () => {
        active -= 1;
        this.complete = true;
        this.naturalWidth = 640;
        this.naturalHeight = 640;
        this.onload?.();
      };
    }

    get src() {
      return this._src;
    }
  }
  const covers = loadCovers(GatedImage);
  for (let index = 0; index < 10; index += 1) {
    covers.getCoverUrl({ ...track, id: `T${index}`, thumbnail: `https://example.com/${index}.jpg` }, 64);
  }
  covers.getCoverUrl({ ...track, id: "T0", thumbnail: "https://example.com/0.jpg" }, 128);
  await tick();
  assert.equal(maxActive, 4);
  assert.equal(created.length, 4);

  for (let guard = 0; guard < 200; guard += 1) {
    const next = created.find((image) => image.release && !image.released);
    if (!next) break;
    next.released = true;
    next.release();
    await tick();
  }
  assert.ok(maxActive <= 4);
  assert.equal(created.length, 10);
  assert.equal(covers.getCoverCacheStats().urls, 11);
});

test("las paletas en vuelo de la misma portada comparten una sola carga", async () => {
  const covers = loadCovers();
  const first = covers.getPalette("https://example.com/palette.jpg");
  const second = covers.getPalette("https://example.com/palette.jpg");
  assert.equal(first, second);
  assert.ok(await first);
  covers.clearCoverCaches();
  assert.deepEqual(JSON.parse(JSON.stringify(covers.getCoverCacheStats())), { images: 0, urls: 0, palettes: 0, pending: 0 });
});

test("las playlists locales se cargan, crean, renombran, editan, reproducen y eliminan", async () => {
  const saved = [];
  const PlayerWithApi = loadPlayer({
    getState: async () => baseState({ localPlaylists: [{ id: "local-old", title: "Guardada", tracks: [track] }] }),
    saveState: async (state) => { saved.push(state); },
  });
  const player = new PlayerWithApi();
  await player.init();
  assert.equal(player.localPlaylistEntries[0].title, "Guardada");

  const created = player.createLocalPlaylist("Viajes");
  assert.throws(() => player.createLocalPlaylist("viajes"), /Ya existe/);
  player.renameLocalPlaylist(created.id, "Viajes largos");
  assert.equal(player.addToLocalPlaylist(created.id, [track, track]), 1);
  assert.equal(player.localPlaylistEntries.find((playlist) => playlist.id === created.id).tracks.length, 1);
  assert.equal(player.removeFromLocalPlaylist(created.id, track.id), true);
  assert.equal(player.removeFromLocalPlaylist(created.id, track.id), false);
  player.addToLocalPlaylist(created.id, [track]);

  let played = null;
  player.playQueue = async (tracks, index) => { played = { tracks, index }; };
  await player.playLocalPlaylist(created.id);
  assert.equal(played.tracks[0].id, track.id);
  assert.equal(played.index, 0);
  assert.equal(player.deleteLocalPlaylist(created.id), true);
  assert.equal(player.localPlaylistEntries.some((playlist) => playlist.id === created.id), false);
  assert.equal(saved.at(-1).localPlaylists.length, 1);
});

test("borrar historial y caché conserva playlists pero elimina datos derivados", async () => {
  const { Player: PlayerWithStorage, storage } = loadPlayerModule({ saveState: async () => undefined });
  const player = new PlayerWithStorage();
  const playlist = player.createLocalPlaylist("Conservar");
  player.recent = [track];
  player.stats = { items: { VIDEO: { title: track.title, artist: track.artist, thumbnail: track.thumbnail, plays: 1, seconds: 30 } }, weeks: {}, years: {} };
  player.aliases.set("OLD", track);
  player.transitionPlans.set("VIDEO", { crossfadeMs: 3000, transitionAt: 100, duration: 120, analyzed: true });
  player.setStreamCache("VIDEO", "https://example.invalid/audio?signature=secret");
  storage.set("ytm.trackAliases.v1", "old");
  storage.set("ytm.transitionPlans.v2", "old");

  player.clearHistory();
  assert.equal(player.recent.length, 0);
  assert.equal(Object.keys(player.stats.items).length, 0);
  assert.equal(Object.keys(player.stats.weeks).length, 0);
  assert.equal(Object.keys(player.stats.years).length, 0);
  assert.equal(player.localPlaylistEntries[0].id, playlist.id);

  player.clearCaches();
  assert.equal(player.streamCache.size, 0);
  assert.equal(player.aliases.size, 0);
  assert.equal(player.transitionPlans.size, 0);
  assert.equal(storage.has("ytm.trackAliases.v1"), false);
  assert.equal(storage.has("ytm.transitionPlans.v2"), false);
  assert.equal(player.localPlaylistEntries[0].id, playlist.id);
});

test("el EQ activa el proxy, conserva la posición y vuelve al stream normal al desactivarse", async () => {
  const starts = [];
  let stops = 0;
  const PlayerWithApi = loadPlayer({
    startAudioProxy: async (id, gains) => { starts.push({ id, gains }); return "https://127.0.0.1/proxy"; },
    stopAudioProxy: async () => { stops += 1; },
    resolveStream: async () => "https://example.invalid/normal",
  });
  const player = playerWithTrack(PlayerWithApi);
  player.audio.src = "https://example.invalid/old";
  player.audio.currentTime = 42;
  player.audio.paused = false;

  assert.equal(await player.setEqEnabled(true), true);
  assert.equal(player.eqIsEnabled, true);
  assert.equal(starts[0].gains.length, 10);
  assert.equal(player.audio.src, "https://127.0.0.1/proxy");
  assert.equal(player.audio.currentTime, 42);
  assert.equal(player.audio.paused, false);

  assert.equal(await player.setEqEnabled(false), true);
  assert.equal(stops, 1);
  assert.equal(player.eqIsEnabled, false);
  assert.equal(player.audio.src, "https://example.invalid/normal");
});

test("un fallo al activar el EQ lo desactiva y continúa con el stream normal", async () => {
  let stops = 0;
  const PlayerWithApi = loadPlayer({
    startAudioProxy: async () => { throw new Error("proxy caído"); },
    stopAudioProxy: async () => { stops += 1; },
    resolveStream: async () => "https://example.invalid/normal",
  });
  const player = playerWithTrack(PlayerWithApi);
  player.audio.src = "https://example.invalid/old";

  assert.equal(await player.setEqEnabled(true), false);
  assert.equal(stops, 1);
  assert.equal(player.eqIsEnabled, false);
  assert.equal(player.audio.src, "https://example.invalid/normal");
  assert.match(player.eqMessage, /normal/);
});

test("playAt usa el proxy y si falla sigue reproduciendo el stream normal", async () => {
  const PlayerWithApi = loadPlayer({
    startAudioProxy: async () => { throw new Error("sin proxy"); },
    stopAudioProxy: async () => undefined,
    resolveStream: async () => "https://example.invalid/normal",
  });
  const player = playerWithTrack(PlayerWithApi);
  player.eqEnabled = true;
  player.audio.src = "https://example.invalid/old";
  player.crossfadeMs = 0;
  player.loadLoudness = async () => undefined;
  player.analyzeTransition = async () => undefined;

  await player.playAt(0, true);

  assert.equal(player.eqIsEnabled, false);
  assert.equal(player.audio.src, "https://example.invalid/normal");
  assert.equal(player.isPlaying, true);
});

test("los ajustes del EQ se normalizan a 10 bandas y reinician el proxy", async () => {
  const starts = [];
  let counter = 0;
  const PlayerWithApi = loadPlayer({
    startAudioProxy: async (_id, gains) => { starts.push(gains); return `https://127.0.0.1/proxy-${++counter}`; },
    stopAudioProxy: async () => undefined,
    resolveStream: async () => "https://example.invalid/normal",
  });
  const player = playerWithTrack(PlayerWithApi);
  player.audio.src = "https://example.invalid/normal";
  await player.setEqEnabled(true);

  assert.equal(await player.setEqGains(Array(10).fill(99)), true);
  assert.deepEqual(Array.from(player.eqValues), Array(10).fill(12));
  assert.deepEqual(Array.from(starts[1]), Array(10).fill(12));
  assert.equal(player.audio.src, "https://127.0.0.1/proxy-2");
});

test("un error del audio con EQ activo desactiva el proxy y recupera el stream normal", async () => {
  let stops = 0;
  const PlayerWithApi = loadPlayer({
    stopAudioProxy: async () => { stops += 1; },
    resolveStream: async () => "https://example.invalid/normal",
  });
  const player = playerWithTrack(PlayerWithApi);
  player.eqEnabled = true;
  player.eqUrl = "https://127.0.0.1/proxy";
  player.eqVideoId = track.id;
  player.audio.src = player.eqUrl;
  player.audio.currentTime = 18;
  player.audio.paused = false;
  player.audio.error = { code: 4, message: "Format error" };

  await player.recoverStream();

  assert.equal(stops, 1);
  assert.equal(player.eqIsEnabled, false);
  assert.equal(player.audio.src, "https://example.invalid/normal");
  assert.equal(player.audio.currentTime, 18);
});

test("una activación de EQ cancelada por otro canal no deja el control bloqueado", async () => {
  let finishStart;
  let stops = 0;
  const start = new Promise((resolve) => { finishStart = resolve; });
  const PlayerWithApi = loadPlayer({
    startAudioProxy: () => start,
    stopAudioProxy: async () => { stops += 1; },
  });
  const player = playerWithTrack(PlayerWithApi);
  player.audio.src = "https://example.invalid/normal";

  const pending = player.setEqEnabled(true);
  player.queue = [{ ...track, id: "OTHER" }];
  player.index = 0;
  player.playSeq += 1;
  finishStart("https://127.0.0.1/proxy");

  assert.equal(await pending, false);
  assert.equal(player.eqIsPending, false);
  assert.equal(player.eqIsEnabled, false);
  assert.equal(stops, 1);
});

test("un análisis de transición pendiente no repuebla la caché borrada", async () => {
  let finishAnalysis;
  const analysis = new Promise((resolve) => { finishAnalysis = resolve; });
  const PlayerWithApi = loadPlayer({ analyzeTransition: () => analysis });
  const player = playerWithTrack(PlayerWithApi);
  player.crossfadeMode = "auto";

  const pending = player.analyzeTransition(track);
  player.clearCaches();
  finishAnalysis({ crossfadeMs: 3000, transitionAt: 100, duration: 120, analyzed: true });
  await pending;

  assert.equal(player.transitionPlans.size, 0);
  assert.equal(player.pendingTransitions.size, 0);
});

test("las frecuencias EQ del frontend coinciden con Python", () => {
  const { EQ_BANDS } = loadPlayerModule();
  const python = fs.readFileSync(path.join(__dirname, "..", "audio_proxy.py"), "utf8");
  const match = python.match(/BANDS_HZ\s*=\s*\(([^)]*)\)/);
  assert.ok(match, "No se encontró BANDS_HZ en audio_proxy.py");
  const expected = match[1].split(",").map((value) => Number(value.trim())).filter(Number.isFinite);
  assert.deepEqual(Array.from(EQ_BANDS), expected);
});

test("los ajustes EQ se cargan y guardan en localStorage", async () => {
  const { Player: PlayerWithStorage, storage } = loadPlayerModule();
  storage.set("ytm.eqGains.v1", JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
  const player = new PlayerWithStorage();
  assert.deepEqual(Array.from(player.eqValues), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

  assert.equal(await player.setEqGains(Array(10).fill(-4)), true);
  assert.deepEqual(JSON.parse(storage.get("ytm.eqGains.v1")), Array(10).fill(-4));
});

test("el dispositivo de salida se aplica al audio principal, clones y precargas y se persiste", async () => {
  const saved = [];
  const PlayerWithApi = loadPlayer({ saveState: async (state) => { saved.push(state); } });
  const player = new PlayerWithApi();
  player.queue = [track];
  player.index = 0;
  const preload = new FakeAudio();
  const outgoing = new FakeAudio();
  player.preloadCache.set("NEXT", preload);
  player.outgoing = outgoing;

  await player.setOutputDevice("speaker-1");

  assert.equal(player.audio.sinkId, "speaker-1");
  assert.equal(preload.sinkId, "speaker-1");
  assert.equal(outgoing.sinkId, "speaker-1");
  assert.equal(player.selectedOutputDeviceId, "speaker-1");
  assert.equal(saved.at(-1).outputDeviceId, "speaker-1");
});

test("si WebView2 rechaza setSinkId se conserva el dispositivo anterior", async () => {
  const PlayerWithApi = loadPlayer({ saveState: async () => undefined });
  const player = new PlayerWithApi();
  player.audio.failSinkId = "blocked";

  await assert.rejects(() => player.setOutputDevice("blocked"), /dispositivo actual/);
  assert.equal(player.selectedOutputDeviceId, "");
  assert.equal(player.audio.sinkId, "");
});

test("las nuevas precargas y clones usan el dispositivo guardado", async () => {
  const nextTrack = { ...track, id: "NEXT" };
  const PlayerWithApi = loadPlayer({ resolveStream: async () => "https://example.invalid/next" });
  const player = playerWithTrack(PlayerWithApi);
  player.outputDeviceId = "speaker-2";
  player.audio.src = "https://example.invalid/current";
  player.audio.duration = 120;
  player.audio.readyState = 3;

  player.preloadTrack(nextTrack);
  await player.preloadPending.get(nextTrack.id);
  assert.equal(player.preloadCache.get(nextTrack.id).sinkId, "speaker-2");

  const clone = await player.createOutgoingClone(player.playSeq);
  assert.equal(clone.sinkId, "speaker-2");
});

test("Media Session usa play y pause explícitos sin alternar dos veces", () => {
  const player = playerWithTrack();
  player.audio.src = "https://example.invalid/audio";

  assert.equal(player.handleMediaCommand("play", "session"), true);
  assert.equal(player.audio.paused, false);
  assert.equal(player.audio.playCalls, 1);
  assert.equal(player.handleMediaCommand("pause", "session"), true);
  assert.equal(player.audio.paused, true);
  assert.equal(player.audio.playCalls, 1);
});

test("Tauri y Media Session no duplican la misma acción multimedia", () => {
  const player = playerWithTrack();
  player.audio.src = "https://example.invalid/audio";

  assert.equal(player.handleMediaCommand("playpause", "global"), true);
  assert.equal(player.handleMediaCommand("play", "session"), false);
  assert.equal(player.audio.playCalls, 1);

  let nextCalls = 0;
  player.next = () => { nextCalls += 1; };
  assert.equal(player.handleMediaCommand("nexttrack", "global"), true);
  assert.equal(player.handleMediaCommand("nexttrack", "session"), false);
  assert.equal(player.handleMediaCommand("nexttrack", "global"), true);
  assert.equal(nextCalls, 2);
});

test("seekto de Media Session usa segundos absolutos y limita el rango", () => {
  const player = playerWithTrack();
  player.audio.duration = 120;
  player.seekTo(35);
  assert.equal(player.audio.currentTime, 35);
  player.seekTo(500);
  assert.equal(player.audio.currentTime, 120);
  player.seekTo(-10);
  assert.equal(player.audio.currentTime, 0);
});

test("la API expone privacidad, diagnóstico y proxy sin renombrar comandos", async () => {
  const calls = [];
  const api = loadApi(async (command, args) => { calls.push({ command, args }); return command === "start_audio_proxy" ? "https://127.0.0.1/proxy" : undefined; });

  await api.clearCookies();
  await api.exportDiagnostics("C:\\temp\\sonqo.txt");
  await api.startAudioProxy("VIDEO", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  await api.stopAudioProxy();

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { command: "clear_cookies" },
    { command: "export_diagnostics", args: { path: "C:\\temp\\sonqo.txt" } },
    { command: "start_audio_proxy", args: { videoId: "VIDEO", gains: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] } },
    { command: "stop_audio_proxy" },
  ]);
});
