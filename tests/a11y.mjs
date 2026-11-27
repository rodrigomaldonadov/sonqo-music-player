#!/usr/bin/env node

/**
 * Auditoría automatizada de accesibilidad para la ventana principal.
 *
 * Requiere las devDependencies axe-core y playwright, además del navegador de
 * Playwright. No instala nada ni modifica el proyecto.
 *
 * Uso:
 *   node tests/a11y.mjs
 *   node tests/a11y.mjs --headed
 *   node tests/a11y.mjs --strict
 *   node tests/a11y.mjs --json
 *
 * --strict también falla cuando axe no puede completar una comprobación.
 * La ventana login de YouTube Music nunca se abre ni se audita. Playwright usa
 * Chromium: esta auditoría complementa, pero no sustituye, la prueba en WebView2.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BASE_URL = "http://localhost:1421";
const ORIGIN = new URL(BASE_URL).origin;
const VIEWPORT = { width: 1180, height: 760 };
const STARTUP_TIMEOUT_MS = 30_000;
const UI_TIMEOUT_MS = 20_000;
const WCAG_AA_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
];
const LOGIN_EXCLUSIONS = [
  ["#cookies-modal"],
  ["#login-status"],
  ["iframe[src*='music.youtube.com']"],
];
const IMPACT_LABELS = {
  critical: "Crítica",
  serious: "Alta",
  moderate: "Media",
  minor: "Baja",
};

function usage() {
  return `Auditoría WCAG 2.2 AA de la ventana principal (${BASE_URL})

Opciones:
  --headed   Muestra Chromium durante la auditoría.
  --strict   Devuelve error también por comprobaciones incompletas de axe.
  --json     Imprime únicamente el informe completo en JSON.
  --help     Muestra esta ayuda.

Códigos de salida: 0 = sin hallazgos bloqueantes, 1 = fallos de auditoría,
2 = error de configuración o arranque.`;
}

function parseArgs(argv) {
  const options = { headed: false, strict: false, json: false, help: false };
  for (const arg of argv) {
    if (arg === "--headed") options.headed = true;
    else if (arg === "--strict") options.strict = true;
    else if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`Opción desconocida: ${arg}. Usa --help para ver las opciones.`);
  }
  return options;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function isConnectionError(error) {
  if (!error || typeof error !== "object") return false;
  const code = error.code ?? error.cause?.code;
  if (code && ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN"].includes(code)) return true;
  return Boolean(error.cause && isConnectionError(error.cause));
}

async function probeAppServer() {
  try {
    const response = await fetch(BASE_URL, {
      headers: { accept: "text/html" },
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) {
      throw new Error(`El puerto 1421 responde con HTTP ${response.status}, pero no es la app esperada.`);
    }
    const html = await response.text();
    if (!html.includes('id="app"') || !html.includes("/src/main.ts")) {
      throw new Error("Hay otro servicio en el puerto 1421. Detén ese servicio antes de auditar yt-music-player.");
    }
    return true;
  } catch (error) {
    if (isConnectionError(error)) return false;
    throw error;
  }
}

async function waitForAppServer(child) {
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await probeAppServer()) return;
    if (child.exitCode !== null || child.signalCode) {
      throw new Error(`Vite terminó antes de estar listo.\n${child.output.trim() || "(sin salida)"}`);
    }
    await delay(200);
  }
  throw new Error(`Vite no respondió en ${BASE_URL} tras ${STARTUP_TIMEOUT_MS / 1000} s.\n${child.output.trim()}`);
}

async function ensureVite() {
  if (await probeAppServer()) return { child: null, owned: false };

  const viteBin = path.join(ROOT, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(viteBin)) {
    throw new Error("No se encontró Vite. Instala las dependencias del proyecto antes de ejecutar esta auditoría.");
  }

  const child = spawn(process.execPath, [viteBin, "--host", "localhost", "--port", "1421", "--strictPort"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.output = "";
  const capture = (chunk) => {
    child.output = `${child.output}${chunk.toString()}`.slice(-16_000);
  };
  child.stdout.on("data", capture);
  child.stderr.on("data", capture);
  child.on("error", (error) => {
    child.output = `${child.output}\n${errorMessage(error)}`;
  });

  try {
    await waitForAppServer(child);
    return { child, owned: true };
  } catch (error) {
    await stopOwnedVite(child);
    throw error;
  }
}

async function stopOwnedVite(child) {
  if (!child || child.exitCode !== null || child.signalCode) return;

  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 3_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill();
  });
}

function coverDataUrl(color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><rect width="300" height="300" rx="24" fill="${color}"/><circle cx="150" cy="118" r="54" fill="#fff" opacity=".9"/><path d="M64 264c8-62 38-94 86-94s78 32 86 94" fill="#fff" opacity=".9"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function mockPayload() {
  const covers = [coverDataUrl("#d64f45"), coverDataUrl("#356ea8"), coverDataUrl("#738b3c"), coverDataUrl("#9a5b93")];
  const titles = [
    "Canción de prueba uno",
    "Canción de prueba dos",
    "Canción de prueba tres",
    "Canción de prueba cuatro",
    "Canción de prueba cinco",
    "Canción de prueba seis",
  ];
  const tracks = titles.map((title, index) => ({
    id: `a11y-track-${index + 1}`,
    title,
    artist: `Artista de prueba ${(index % 3) + 1}`,
    artists: [
      { name: `Artista de prueba ${(index % 3) + 1}`, id: `a11y-artist-${(index % 3) + 1}` },
      { name: "Artista invitado", id: "a11y-guest" },
    ],
    duration: "3:24",
    thumbnail: covers[index % covers.length],
    album: "Álbum de prueba",
    artistId: `a11y-artist-${(index % 3) + 1}`,
    albumId: `a11y-album-${(index % 2) + 1}`,
  }));
  const playlists = [
    { id: "a11y-playlist-1", title: "Playlist de prueba uno", count: tracks.length },
    { id: "a11y-playlist-2", title: "Playlist de prueba dos", count: 3 },
  ];
  return {
    tracks,
    playlists,
    appDataDir: "C:\\Users\\a11y\\AppData\\Roaming\\yt-music-player",
    state: {
      queue: tracks.slice(0, 4),
      currentIndex: 0,
      volume: 0.8,
      cookiesPath: "C:\\Users\\a11y\\cookies.txt",
      recent: tracks.slice(2, 6),
      playbackRate: 1,
      normalizationLufs: -16,
      crossfadeMode: "auto",
      listeningStats: { items: {}, weeks: {}, years: {} },
    },
  };
}

async function installTauriMock(page, payload) {
  await page.addInitScript((data) => {
    const callbacks = new Map();
    const onceCallbacks = new Set();
    const commands = [];
    let nextCallbackId = 1;
    let nextListenerId = 1;
    let state = data.state;

    async function invoke(command, args = {}) {
      commands.push(command);
      if (commands.length > 200) commands.shift();

      switch (command) {
        case "get_state":
          return structuredClone(state);
        case "save_state":
          state = { ...state, ...args.state };
          return null;
        case "set_cookies":
          state = { ...state, cookiesPath: args.path };
          return null;
        case "liked":
        case "history":
        case "search":
        case "suggestions":
        case "playlist_tracks":
          return structuredClone(data.tracks);
        case "playlists":
          return structuredClone(data.playlists);
        case "account_action":
          if (args.action === "playlists") return JSON.stringify(data.playlists);
          return JSON.stringify({ ok: true });
        case "lyrics":
          return {
            lines: [
              { time: 0, text: "Esta es una letra de prueba." },
              { time: 8, text: "La accesibilidad también se puede auditar." },
              { time: 16, text: "Los controles deben tener nombres claros." },
            ],
            synced: true,
            source: "mock",
          };
        case "update_ytdlp":
          return { updated: false, version: "a11y-mock" };
        case "track_loudness":
          return { loudnessLkfs: null };
        case "analyze_transition":
          return { crossfadeMs: 6000, transitionAt: 180, duration: 204, analyzed: true };
        case "resolve_stream":
          return "data:audio/wav;base64,";
        case "plugin:path|resolve":
        case "plugin:path|resolve_directory":
          return data.appDataDir;
        case "plugin:event|listen":
          return nextListenerId++;
        case "plugin:event|emit":
        case "plugin:window|set_size":
        case "plugin:window|set_always_on_top":
        case "plugin:window|minimize":
        case "plugin:window|toggle_maximize":
        case "plugin:window|close":
        case "open_login":
        case "close_login":
          return null;
        case "plugin:window|is_minimized":
        case "plugin:window|is_maximized":
          return false;
        case "plugin:window|is_focused":
          return true;
        case "plugin:window|is_decorated":
          return false;
        case "plugin:window|scale_factor":
          return 1;
        case "finish_login":
          return false;
        default:
          return null;
      }
    }

    // @tauri-apps/api/event.listen usa invoke("plugin:event|listen") y
    // transformCallback; el mock cubre ambos lados sin abrir otra webview.
    window.__TAURI_INTERNALS__ = {
      invoke,
      metadata: {
        currentWindow: { label: "main" },
        currentWebview: { label: "main", windowLabel: "main" },
        windows: [{ label: "main" }],
        webviews: [{ label: "main", windowLabel: "main" }],
      },
      transformCallback(callback, once = false) {
        const id = nextCallbackId++;
        callbacks.set(id, callback);
        if (once) onceCallbacks.add(id);
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
        onceCallbacks.delete(id);
        return true;
      },
      runCallback(id, payload) {
        const callback = callbacks.get(id);
        if (onceCallbacks.has(id)) {
          callbacks.delete(id);
          onceCallbacks.delete(id);
        }
        callback?.(payload);
        return true;
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(_event, id) {
        callbacks.delete(id);
        onceCallbacks.delete(id);
      },
    };
    window.__A11Y_MOCK_COMMANDS__ = commands;
    localStorage.clear();
  }, payload);
}

async function waitForMainUi(page) {
  await page.waitForFunction(() => {
    const content = document.querySelector("#content");
    const account = document.querySelector("#account-label");
    return Boolean(
      content?.querySelector("#home-hero") &&
      !content.querySelector(".skeleton-hero, .skeleton-row, .skeleton-card") &&
      account?.textContent?.trim() === "Cuenta conectada" &&
      document.querySelector("#btn-play") &&
      document.querySelector("#volume"),
    );
  }, null, { timeout: UI_TIMEOUT_MS });

  const playerError = (await page.locator("#player-error").textContent())?.trim();
  if (playerError) throw new Error(`La UI principal mostró un error al cargar: ${playerError}`);
}

async function settleUi(page) {
  await page.evaluate(async () => {
    if (document.fonts?.ready) await document.fonts.ready;
    const visibleImages = [...document.querySelectorAll("img")].filter((image) => {
      const rect = image.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight;
    });
    await Promise.all(visibleImages.map((image) => {
      if (image.complete) return Promise.resolve();
      return new Promise((resolve) => {
        image.addEventListener("load", resolve, { once: true });
        image.addEventListener("error", resolve, { once: true });
      });
    }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

function cleanText(value, maxLength = 500) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

function normalizeIssue(issue) {
  return {
    id: issue.id,
    impact: issue.impact,
    help: issue.help,
    description: issue.description,
    helpUrl: issue.helpUrl,
    tags: issue.tags,
    nodes: issue.nodes.map((node) => ({
      target: node.target,
      html: cleanText(node.html),
      failureSummary: cleanText(node.failureSummary, 1_000),
    })),
  };
}

async function runAxe(page, axeSource) {
  if (!(await page.evaluate(() => Boolean(window.axe)))) {
    await page.addScriptTag({ content: axeSource });
  }
  const supportsWcag22 = await page.evaluate(() => window.axe.getRules(["wcag22aa"]).length > 0);
  if (!supportsWcag22) {
    throw new Error("La versión de axe-core no incluye WCAG 2.2 AA. Usa axe-core 4.10 o superior.");
  }

  const result = await page.evaluate(async ({ tags, exclusions }) => window.axe.run(
    { exclude: exclusions },
    { runOnly: { type: "tag", values: tags }, resultTypes: ["violations", "incomplete", "passes", "inapplicable"] },
  ), { tags: WCAG_AA_TAGS, exclusions: LOGIN_EXCLUSIONS });

  return {
    axeVersion: await page.evaluate(() => window.axe.version),
    url: page.url(),
    violations: result.violations.map(normalizeIssue),
    incomplete: result.incomplete.map(normalizeIssue),
    passedRules: result.passes.length,
    inapplicableRules: result.inapplicable.length,
  };
}

async function scanScenario(page, axeSource, name, prepare, readySelector, cleanup = async () => {}) {
  let outcome;
  try {
    await prepare();
    await page.locator(readySelector).first().waitFor({ state: "visible", timeout: UI_TIMEOUT_MS });
    await settleUi(page);
    outcome = { name, ...(await runAxe(page, axeSource)) };
  } catch (error) {
    outcome = { name, error: errorMessage(error) };
  }

  try {
    await cleanup();
  } catch (error) {
    outcome.error = [outcome.error, `No se pudo restaurar la vista: ${errorMessage(error)}`]
      .filter(Boolean)
      .join(" ");
  }
  return outcome;
}

async function auditMainWindow(page, axeSource) {
  const scenarios = [];
  scenarios.push(await scanScenario(page, axeSource, "Inicio", async () => {}, "#home-hero"));

  scenarios.push(await scanScenario(page, axeSource, "Resultados de búsqueda", async () => {
    await page.locator("#search-input").fill("Canción de prueba");
    await page.locator("#search-input").press("Enter");
    await page.waitForFunction(() =>
      document.querySelectorAll("#content .track-row").length > 0 &&
      !document.querySelector("#content .skeleton-row"),
    null, { timeout: UI_TIMEOUT_MS });
  }, "#content .track-row"));

  scenarios.push(await scanScenario(page, axeSource, "Biblioteca", async () => {
    await page.locator('.nav__item[data-view="library"]').click();
  }, "#content .playlist-card"));

  scenarios.push(await scanScenario(page, axeSource, "Cola de reproducción", async () => {
    await page.locator("#btn-queue").click();
  }, "#queue-list .queue-row", async () => {
    if (await page.locator("#queue-panel").isVisible()) await page.locator("#queue-close").click();
    await page.locator("#queue-panel").waitFor({ state: "hidden" });
  }));

  scenarios.push(await scanScenario(page, axeSource, "Reproducción completa", async () => {
    await page.locator("#np-open").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => {
      const lyrics = document.querySelector("#np-lyrics");
      return lyrics &&
        (lyrics.querySelector(".lyric-line") || lyrics.querySelector(".lyrics-empty")) &&
        !lyrics.querySelector(".skeleton-row");
    }, null, { timeout: UI_TIMEOUT_MS });
  }, "#np-view", async () => {
    if (await page.locator("#np-view").isVisible()) await page.keyboard.press("Escape");
    await page.locator("#np-view").waitFor({ state: "hidden" });
  }));

  scenarios.push(await scanScenario(page, axeSource, "Atajos y controles", async () => {
    await page.locator("#shortcuts-btn").click();
  }, "#shortcuts-modal", async () => {
    if (await page.locator("#shortcuts-modal").isVisible()) await page.keyboard.press("Escape");
    await page.locator("#shortcuts-modal").waitFor({ state: "hidden" });
  }));

  scenarios.push(await scanScenario(page, axeSource, "Mini reproductor", async () => {
    await page.locator("#btn-mini").click();
  }, ".app.compact", async () => {
    if (await page.locator(".app.compact").count()) await page.locator("#btn-mini").click();
    await page.locator(".app:not(.compact)").waitFor({ state: "visible" });
  }));

  return scenarios;
}

function issueKey(issue) {
  return `${issue.id}\u0000${JSON.stringify(issue.nodes.map((node) => node.target))}`;
}

function groupIssues(scenarios, type) {
  const groups = new Map();
  for (const scenario of scenarios) {
    for (const issue of scenario[type] ?? []) {
      const key = issueKey(issue);
      if (!groups.has(key)) groups.set(key, { ...issue, scenarios: [], occurrences: 0 });
      const group = groups.get(key);
      group.scenarios.push(scenario.name);
      group.occurrences += issue.nodes.length;
    }
  }
  return [...groups.values()];
}

function formatTarget(target) {
  if (Array.isArray(target)) return target.map(formatTarget).join(" ");
  return String(target);
}

function impactRank(impact) {
  return { critical: 4, serious: 3, moderate: 2, minor: 1 }[impact] ?? 0;
}

function printHumanReport(report, options) {
  const violations = report.violations;
  const incomplete = report.incomplete;
  const errors = report.errors;
  console.log(`\nAuditoría WCAG 2.2 AA — ventana principal`);
  console.log(`URL: ${report.url} · Viewport: ${report.viewport.width}×${report.viewport.height}`);
  console.log(`Vite: ${report.server.started ? "iniciado por la auditoría" : "ya activo"} · axe-core: ${report.axeVersion ?? "n/d"}`);
  console.log(`Vistas auditadas: ${report.scenarios.filter((scenario) => !scenario.error).length}/${report.scenarios.length}`);
  console.log(`Violaciones: ${violations.reduce((sum, issue) => sum + issue.nodes.length, 0)} ocurrencias en ${violations.length} reglas/ubicaciones`);
  console.log(`Pendientes de revisión: ${incomplete.reduce((sum, issue) => sum + issue.nodes.length, 0)} ocurrencias${options.strict ? " (bloqueantes con --strict)" : ""}`);
  console.log(`Reglas superadas: ${report.scenarios.reduce((sum, scenario) => sum + (scenario.passedRules ?? 0), 0)}`);

  for (const issue of violations.sort((a, b) => impactRank(b.impact) - impactRank(a.impact))) {
    console.log(`\n[${IMPACT_LABELS[issue.impact] ?? issue.impact}] ${issue.id} — ${issue.help}`);
    console.log(`  Vistas: ${[...new Set(issue.scenarios)].join(", ")} · Ocurrencias: ${issue.occurrences}`);
    console.log(`  WCAG: ${issue.tags.filter((tag) => tag.startsWith("wcag")).join(", ")}`);
    for (const node of issue.nodes.slice(0, 6)) {
      console.log(`  Ubicación: ${formatTarget(node.target)}`);
      if (node.failureSummary) console.log(`  Evidencia: ${node.failureSummary}`);
    }
    if (issue.nodes.length > 6) console.log(`  … ${issue.nodes.length - 6} ubicaciones más (usa --json para el detalle).`);
    console.log(`  Recomendación: ${issue.helpUrl}`);
  }

  if (incomplete.length) {
    console.log("\nComprobaciones que axe no pudo resolver automáticamente:");
    for (const issue of incomplete.slice(0, 10)) {
      console.log(`  - ${issue.id}: ${issue.help} (${[...new Set(issue.scenarios)].join(", ")})`);
      console.log(`    ${issue.helpUrl}`);
    }
    if (incomplete.length > 10) console.log(`  … ${incomplete.length - 10} grupos más (usa --json).`);
  }

  if (errors.length) {
    console.log("\nErrores de ejecución o alcance:");
    for (const error of errors) console.log(`  - ${error}`);
  }

  if (!violations.length && !incomplete.length && !errors.length) {
    console.log("\nNo se detectaron violaciones WCAG AA automatizables en las vistas comprobadas.");
  }
  console.log("\nNota: axe/Chromium no sustituye la revisión manual de teclado, foco, zoom, contenido dinámico ni la prueba real en WebView2.");
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`[Error] ${errorMessage(error)}`);
    process.exitCode = 2;
    return;
  }

  if (options.help) {
    console.log(usage());
    return;
  }
  if (Number(process.versions.node.split(".")[0]) < 18) {
    console.error("[Error] Se requiere Node.js 18 o superior.");
    process.exitCode = 2;
    return;
  }

  let server;
  let browser;
  try {
    let chromium;
    let axe;
    let axeSource;
    try {
      const [playwright, axeModule] = await Promise.all([import("playwright"), import("axe-core")]);
      chromium = playwright.chromium;
      axe = axeModule.default ?? axeModule;
      if (typeof axe.source !== "string") throw new Error("axe-core no expone su fuente para inyectarla en la página.");
      axeSource = () => axe.source;
    } catch (error) {
      throw new Error(`Faltan dependencias de auditoría (axe-core/playwright). Añádelas como devDependencies y ejecuta la instalación habitual del proyecto. Detalle: ${errorMessage(error)}`);
    }

    server = await ensureVite();
    if (!options.json) console.log(`Vite ${server.owned ? "iniciado" : "reutilizado"} en ${BASE_URL}`);

    try {
      browser = await chromium.launch({ headless: !options.headed });
    } catch (error) {
      throw new Error(`Playwright no pudo iniciar Chromium. Instala su navegador con «npx playwright install chromium» y vuelve a intentarlo. Detalle: ${errorMessage(error)}`);
    }
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    page.setDefaultTimeout(UI_TIMEOUT_MS);

    const extraPages = [];
    const pageErrors = [];
    context.on("page", (openedPage) => {
      if (openedPage !== page) extraPages.push(openedPage.url());
    });
    page.on("pageerror", (error) => pageErrors.push(errorMessage(error)));

    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN || url.protocol === "data:" || url.protocol === "blob:") {
        await route.continue();
      } else {
        await route.abort("blockedbyclient");
      }
    });

    await installTauriMock(page, mockPayload());
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await waitForMainUi(page);

    const scenarios = await auditMainWindow(page, axeSource());
    const scope = await page.evaluate(() => ({
      url: location.href,
      frames: window.frames.length,
      iframes: document.querySelectorAll("iframe").length,
      commands: window.__A11Y_MOCK_COMMANDS__ ?? [],
    }));
    const errors = [
      ...scenarios.filter((scenario) => scenario.error).map((scenario) => `${scenario.name}: ${scenario.error}`),
      ...pageErrors.map((error) => `Error de JavaScript: ${error}`),
    ];
    if (new URL(scope.url).origin !== ORIGIN) errors.push(`La página auditada salió de la ventana principal: ${scope.url}`);
    // Window.frames cuenta solo marcos hijos; la ventana principal no se incluye.
    if (scope.frames !== 0 || scope.iframes) errors.push("Se detectó un iframe; no se audita contenido externo/login.");
    if (extraPages.length) errors.push(`Se abrieron páginas adicionales fuera de la ventana principal: ${extraPages.join(", ")}`);
    if (scope.commands.includes("open_login")) errors.push("El mock recibió open_login; la auditoría debe excluir la ventana login.");

    const violations = groupIssues(scenarios, "violations");
    const incomplete = groupIssues(scenarios, "incomplete");
    const report = {
      generatedAt: new Date().toISOString(),
      url: BASE_URL,
      viewport: VIEWPORT,
      server: { started: server.owned, owned: server.owned },
      axeVersion: scenarios.find((scenario) => scenario.axeVersion)?.axeVersion ?? null,
      tags: WCAG_AA_TAGS,
      excludedLoginSelectors: LOGIN_EXCLUSIONS.map((selector) => selector[0]),
      scenarios,
      violations,
      incomplete,
      errors,
      mockCommands: [...new Set(scope.commands)].sort(),
    };

    if (options.json) console.log(JSON.stringify(report, null, 2));
    else printHumanReport(report, options);

    const failed = violations.length > 0 || errors.length > 0 || (options.strict && incomplete.length > 0);
    process.exitCode = failed ? 1 : 0;
  } catch (error) {
    if (options.json) {
      console.log(JSON.stringify({ generatedAt: new Date().toISOString(), fatalError: errorMessage(error) }, null, 2));
    } else {
      console.error(`\n[Error] ${errorMessage(error)}`);
      if (error instanceof Error && error.stack) console.error(error.stack);
      console.error("\nRequisitos: dependencias del proyecto, devDeps axe-core/playwright y navegador de Playwright instalado.");
    }
    process.exitCode = 2;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    await stopOwnedVite(server?.child);
  }
}

await main();
