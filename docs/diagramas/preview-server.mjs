#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIAGRAMS_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOST = process.env.PREVIEW_HOST ?? "127.0.0.1";
const PORT = Number(process.env.PREVIEW_PORT ?? 55569);
const PLANTUML_SERVER = (
  process.env.PLANTUML_SERVER ?? "http://127.0.0.1:55566"
).replace(/\/+$/, "");

const PLANTUML_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_";

function encodePlantUml(text) {
  const compressed = zlib.deflateRawSync(Buffer.from(text, "utf8"), {
    level: 9,
  });
  let out = "";
  for (let i = 0; i < compressed.length; i += 3) {
    const b1 = compressed[i];
    const b2 = i + 1 < compressed.length ? compressed[i + 1] : 0;
    const b3 = i + 2 < compressed.length ? compressed[i + 2] : 0;
    const c1 = b1 >> 2;
    const c2 = ((b1 & 0x3) << 4) | (b2 >> 4);
    const c3 = ((b2 & 0xf) << 2) | (b3 >> 6);
    const c4 = b3 & 0x3f;
    out +=
      PLANTUML_ALPHABET[c1 & 0x3f] +
      PLANTUML_ALPHABET[c2 & 0x3f] +
      PLANTUML_ALPHABET[c3 & 0x3f] +
      PLANTUML_ALPHABET[c4 & 0x3f];
  }
  return out;
}

function listPumlFiles() {
  return fs
    .readdirSync(DIAGRAMS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".puml"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));
}

function resolvePumlFile(name) {
  if (!name || path.basename(name) !== name || !name.endsWith(".puml")) {
    return null;
  }
  const fullPath = path.join(DIAGRAMS_DIR, name);
  if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
    return null;
  }
  return fullPath;
}

function normalizeCliFileArg(rawArg) {
  if (!rawArg) return null;
  const withExt = rawArg.endsWith(".puml") ? rawArg : `${rawArg}.puml`;
  if (withExt.includes("/") || withExt.includes("\\")) {
    const resolved = path.resolve(withExt);
    if (path.dirname(resolved) !== DIAGRAMS_DIR) {
      return null;
    }
    return path.basename(resolved);
  }
  return withExt;
}

function printHelp() {
  console.log(`Uso: node docs/diagramas/preview-server.mjs [arquivo.puml] [opções]

Argumentos:
  arquivo.puml   Diagrama inicial (ex: caso_de_uso_02.puml, caso_de_uso_02 ou docs/diagramas/caso_de_uso_02.puml).
                 Quando informado, define o diagrama padrão e abre o navegador automaticamente.

Opções:
  --open         Abre o navegador automaticamente ao iniciar.
  --no-open      Não abre o navegador automaticamente.
  -h, --help     Exibe esta ajuda.`);
}

function parseCliArgs(argv) {
  let fileArg = null;
  let openFlag = null;

  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    }
    if (arg === "--open") {
      openFlag = true;
      continue;
    }
    if (arg === "--no-open") {
      openFlag = false;
      continue;
    }
    if (arg.startsWith("-")) {
      console.error(`Opção desconhecida: ${arg}`);
      printHelp();
      process.exit(1);
    }
    if (fileArg !== null) {
      console.error(`Informe apenas um arquivo por execução (recebido extra: ${arg}).`);
      process.exit(1);
    }
    fileArg = arg;
  }

  return {
    fileArg,
    shouldOpen: openFlag ?? fileArg !== null,
  };
}

function openInBrowser(targetUrl) {
  let command;
  let args;
  if (process.platform === "darwin") {
    command = "open";
    args = [targetUrl];
  } else if (process.platform === "win32") {
    command = "cmd";
    args = ["/c", "start", "", targetUrl];
  } else {
    command = "xdg-open";
    args = [targetUrl];
  }

  const child = spawn(command, args, { detached: true, stdio: "ignore" });
  child.on("error", (err) => {
    console.warn(`Não foi possível abrir o navegador automaticamente (${command}): ${err.message}`);
  });
  child.unref();
}

const cli = parseCliArgs(process.argv.slice(2));
let DEFAULT_FILE = "";
if (cli.fileArg !== null) {
  const normalized = normalizeCliFileArg(cli.fileArg);
  if (!normalized || !resolvePumlFile(normalized)) {
    const available = listPumlFiles();
    console.error(`Arquivo "${cli.fileArg}" não encontrado em ${DIAGRAMS_DIR}.`);
    console.error(
      available.length > 0
        ? `Arquivos disponíveis:\n  - ${available.join("\n  - ")}`
        : "Nenhum arquivo .puml encontrado na pasta."
    );
    process.exit(1);
  }
  DEFAULT_FILE = normalized;
}

async function renderDiagramSvg(fileName) {
  const fullPath = resolvePumlFile(fileName);
  if (!fullPath) {
    return {
      ok: false,
      status: 404,
      error: `Arquivo "${fileName ?? ""}" não encontrado em ${DIAGRAMS_DIR}.`,
    };
  }

  const source = fs.readFileSync(fullPath, "utf8");
  if (!source.trim()) {
    return {
      ok: false,
      status: 422,
      error: `O arquivo "${fileName}" está vazio.`,
    };
  }

  const encoded = encodePlantUml(source);
  const targetUrl = `${PLANTUML_SERVER}/svg/${encoded}`;

  try {
    const response = await fetch(targetUrl);
    const contentType = response.headers.get("content-type") ?? "";
    const body = await response.text();

    if (contentType.includes("image/svg+xml") || body.trimStart().startsWith("<svg") || body.trimStart().startsWith("<?xml")) {
      return {
        ok: response.ok,
        status: response.status,
        svg: body,
        syntaxError: !response.ok,
        updatedAt: new Date().toLocaleTimeString("pt-BR"),
      };
    }

    return {
      ok: false,
      status: response.status,
      error: `Servidor PlantUML respondeu HTTP ${response.status}.`,
    };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      error: `Não foi possível conectar ao PlantUML Server em ${PLANTUML_SERVER}. Verifique se o container está rodando (docker compose up -d em docs/diagramas). Detalhe: ${err.message}`,
    };
  }
}

const sseClients = new Set();

function broadcastChange(fileName) {
  const payload = JSON.stringify({
    file: fileName,
    files: listPumlFiles(),
    ts: Date.now(),
  });
  for (const res of sseClients) {
    res.write(`event: change\ndata: ${payload}\n\n`);
  }
}

let debounceTimer = null;
let pendingFile = null;

fs.watch(DIAGRAMS_DIR, (_eventType, filename) => {
  const name = typeof filename === "string" ? filename : null;
  if (name && name.endsWith(".puml")) {
    pendingFile = name;
  } else if (pendingFile === null) {
    pendingFile = null;
  }

  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const target = pendingFile;
    pendingFile = null;
    broadcastChange(target);
  }, 120);
});

setInterval(() => {
  for (const res of sseClients) {
    res.write(": ping\n\n");
  }
}, 25000).unref();

function buildHtml() {
  return `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PlantUML Live Preview</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f5f7fa;
      --bar: #ffffff;
      --border: #d8dee6;
      --text: #1f2937;
      --muted: #6b7280;
      --ok: #15803d;
      --warn: #b45309;
      --err: #b91c1c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--text);
      height: 100vh;
      display: flex;
      flex-direction: column;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      padding: 10px 16px;
      background: var(--bar);
      border-bottom: 1px solid var(--border);
    }
    select, button, a.btn {
      font: inherit;
      font-size: 13px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: #fff;
      color: var(--text);
      text-decoration: none;
      cursor: pointer;
    }
    button:hover, a.btn:hover { background: #f3f4f6; }
    .spacer { flex: 1; }
    #status {
      font-size: 12px;
      color: var(--muted);
    }
    #status.ok { color: var(--ok); }
    #status.warn { color: var(--warn); }
    #status.err { color: var(--err); }
    main {
      flex: 1;
      overflow: auto;
      display: grid;
      place-items: center;
      padding: 24px;
    }
    #canvas {
      transform-origin: top center;
      transition: transform 0.08s ease-out;
      background: #ffffff;
      padding: 16px;
      border-radius: 8px;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.06);
      max-width: none;
    }
    #canvas svg {
      display: block;
      height: auto;
    }
    .error-box {
      max-width: 640px;
      padding: 16px 20px;
      border-radius: 8px;
      border: 1px solid #fecaca;
      background: #fef2f2;
      color: var(--err);
      line-height: 1.5;
      white-space: pre-wrap;
    }
  </style>
</head>
<body>
  <header>
    <strong>PlantUML Preview</strong>
    <select id="fileSelect" aria-label="Selecionar diagrama"></select>
    <button id="zoomOut" type="button" title="Diminuir zoom">-</button>
    <button id="zoomReset" type="button" title="Resetar zoom">100%</button>
    <button id="zoomIn" type="button" title="Aumentar zoom">+</button>
    <a id="rawSvgLink" class="btn" target="_blank" rel="noopener">Abrir SVG</a>
    <span class="spacer"></span>
    <span id="status">Conectando...</span>
  </header>
  <main id="viewport">
    <div id="canvas"></div>
  </main>

  <script>
    const fileSelect = document.getElementById("fileSelect");
    const canvas = document.getElementById("canvas");
    const statusEl = document.getElementById("status");
    const rawSvgLink = document.getElementById("rawSvgLink");
    const zoomResetBtn = document.getElementById("zoomReset");

    let currentFile = new URLSearchParams(location.search).get("file") || "";
    let zoom = 1;

    function setStatus(text, level = "") {
      statusEl.textContent = text;
      statusEl.className = level;
    }

    function applyZoom() {
      canvas.style.transform = "scale(" + zoom.toFixed(2) + ")";
      zoomResetBtn.textContent = Math.round(zoom * 100) + "%";
    }

    function populateFiles(files, defaultFile = "") {
      const prev = currentFile;
      fileSelect.innerHTML = "";
      for (const name of files) {
        const opt = document.createElement("option");
        opt.value = name;
        opt.textContent = name;
        fileSelect.appendChild(opt);
      }
      if (files.includes(prev)) {
        currentFile = prev;
      } else if (defaultFile && files.includes(defaultFile)) {
        currentFile = defaultFile;
      } else if (files.length > 0) {
        currentFile = files[0];
      } else {
        currentFile = "";
      }
      fileSelect.value = currentFile;
      syncUrl();
    }

    function syncUrl() {
      if (!currentFile) return;
      const url = new URL(location.href);
      url.searchParams.set("file", currentFile);
      history.replaceState(null, "", url);
      document.title = currentFile + " — PlantUML Preview";
      rawSvgLink.href = "/svg?file=" + encodeURIComponent(currentFile);
    }

    async function renderCurrent() {
      if (!currentFile) {
        canvas.innerHTML = '<div class="error-box">Nenhum arquivo .puml encontrado em docs/diagramas.</div>';
        setStatus("Sem arquivos", "warn");
        return;
      }
      syncUrl();
      setStatus("Renderizando " + currentFile + "...");
      try {
        const res = await fetch("/render?file=" + encodeURIComponent(currentFile), { cache: "no-store" });
        const data = await res.json();
        if (data.svg) {
          canvas.innerHTML = data.svg;
          if (data.syntaxError) {
            setStatus("Erro de sintaxe • " + data.updatedAt, "warn");
          } else {
            setStatus("Atualizado às " + data.updatedAt, "ok");
          }
        } else {
          canvas.innerHTML = "";
          const box = document.createElement("div");
          box.className = "error-box";
          box.textContent = data.error || "Erro desconhecido ao renderizar.";
          canvas.appendChild(box);
          setStatus("Erro ao renderizar", "err");
        }
      } catch (err) {
        canvas.innerHTML = "";
        const box = document.createElement("div");
        box.className = "error-box";
        box.textContent = "Falha na comunicação com preview-server.mjs: " + err.message;
        canvas.appendChild(box);
        setStatus("Desconectado", "err");
      }
    }

    fileSelect.addEventListener("change", () => {
      currentFile = fileSelect.value;
      renderCurrent();
    });

    document.getElementById("zoomIn").addEventListener("click", () => {
      zoom = Math.min(4, zoom + 0.15);
      applyZoom();
    });
    document.getElementById("zoomOut").addEventListener("click", () => {
      zoom = Math.max(0.25, zoom - 0.15);
      applyZoom();
    });
    zoomResetBtn.addEventListener("click", () => {
      zoom = 1;
      applyZoom();
    });
    document.getElementById("viewport").addEventListener("wheel", (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      zoom = Math.min(4, Math.max(0.25, zoom + (e.deltaY < 0 ? 0.1 : -0.1)));
      applyZoom();
    }, { passive: false });

    async function init() {
      const res = await fetch("/files", { cache: "no-store" });
      const data = await res.json();
      populateFiles(data.files || [], data.defaultFile || "");
      await renderCurrent();

      const es = new EventSource("/events");
      es.addEventListener("change", (ev) => {
        const msg = JSON.parse(ev.data);
        if (Array.isArray(msg.files)) {
          populateFiles(msg.files);
        }
        if (!msg.file || msg.file === currentFile) {
          renderCurrent();
        }
      });
      es.onerror = () => {
        setStatus("Reconectando ao servidor de preview...", "warn");
      };
    }

    init();
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);

  if (url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(buildHtml());
    return;
  }

  if (url.pathname === "/files") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify({ files: listPumlFiles(), defaultFile: DEFAULT_FILE }));
    return;
  }

  if (url.pathname === "/events") {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(": connected\n\n");
    sseClients.add(res);
    req.on("close", () => {
      sseClients.delete(res);
    });
    return;
  }

  if (url.pathname === "/render") {
    const file = url.searchParams.get("file");
    const result = await renderDiagramSvg(file);
    res.writeHead(result.status ?? 200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(result));
    return;
  }

  if (url.pathname === "/svg") {
    const file = url.searchParams.get("file");
    const result = await renderDiagramSvg(file);
    if (result.svg) {
      res.writeHead(result.status ?? 200, {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(result.svg);
    } else {
      res.writeHead(result.status ?? 500, {
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end(result.error ?? "Erro ao gerar SVG.");
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not Found");
});

const previewUrl = DEFAULT_FILE
  ? `http://${HOST}:${PORT}/?file=${encodeURIComponent(DEFAULT_FILE)}`
  : `http://${HOST}:${PORT}`;

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    if (DEFAULT_FILE && cli.shouldOpen) {
      console.log(`Servidor de preview já está rodando na porta ${PORT}. Abrindo ${previewUrl}`);
      openInBrowser(previewUrl);
      process.exit(0);
    }
    console.error(
      `Porta ${PORT} já está em uso. Defina outra porta com PREVIEW_PORT=55570 node docs/diagramas/preview-server.mjs`
    );
  } else {
    console.error(err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log(`PlantUML Live Preview em ${previewUrl}`);
  console.log(`PlantUML Server configurado: ${PLANTUML_SERVER}`);
  console.log(`Monitorando: ${DIAGRAMS_DIR}`);
  if (cli.shouldOpen) {
    openInBrowser(previewUrl);
  }
});
