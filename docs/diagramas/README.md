# Preview em Tempo Real de Diagramas PlantUML

Guia para renderizar e pré-visualizar os arquivos `.puml` desta pasta em qualquer navegador, com atualização automática ao salvar, sem instalar `plantuml`, `graphviz` ou pacotes `npm` na máquina.

---

## Visão Geral e Arquitetura

### Pré-requisitos
- **Docker** (com `docker compose`)
- **Node.js** (utiliza apenas módulos nativos: `node:http`, `node:fs`, `node:path`, `node:zlib` e `fetch`)

### Como as duas portas funcionam

| Serviço | Endereço | Arquivo | Papel |
| :--- | :--- | :--- | :--- |
| **PlantUML Server (Docker)** | `http://127.0.0.1:55566` | [`docker-compose.yml`](./docker-compose.yml) | Motor de renderização SVG (`plantuml/plantuml-server:jetty`, já com Java + Graphviz embutidos). |
| **Live Preview Server (Node.js)** | `http://127.0.0.1:55569` | [`preview-server.mjs`](./preview-server.mjs) | Observa os arquivos `.puml` em `docs/diagramas/`, envia o conteúdo para o container na porta `55566` e atualiza o navegador em tempo real via Server-Sent Events (SSE). |

> **Importante:** no navegador, você deve acessar a porta **`55569`** (do `preview-server.mjs`), e não a `55566`. A porta `55566` é apenas o motor interno usado pelo script.

---

## Uso via Terminal

Execute todos os comandos abaixo a partir da **raiz do repositório**.

### 1. Forma direta (recomendada)

Passando o nome do arquivo como segundo argumento, o servidor já define o diagrama como padrão e abre o navegador automaticamente:

```bash
docker compose -f docs/diagramas/docker-compose.yml up -d
node docs/diagramas/preview-server.mjs caso_de_uso_02.puml
```

- Aceita apenas o nome (`caso_de_uso_02.puml` ou `caso_de_uso_02`) ou o caminho (`docs/diagramas/caso_de_uso_02.puml`).
- Se o servidor já estiver rodando na porta `55569`, executar o comando novamente com outro arquivo abre a nova aba no navegador reutilizando o servidor existente.
- Se não quiser abrir o navegador automaticamente, adicione `--no-open`.
- Para ver todas as opções: `node docs/diagramas/preview-server.mjs --help`.

### 2. Passo a passo manual (sem argumento de arquivo)

1. **Subir o container PlantUML (porta `55566`):**
   ```bash
   docker compose -f docs/diagramas/docker-compose.yml up -d
   ```

2. **Iniciar o servidor de live preview (porta `55569`):**
   ```bash
   node docs/diagramas/preview-server.mjs
   ```

3. **Abrir no navegador** (em outro terminal, ou acesse o endereço diretamente no browser):
   ```bash
   # Abre com o primeiro diagrama e seletor para trocar entre todos os .puml:
   xdg-open "http://127.0.0.1:55569/"

   # Ou abre diretamente em um arquivo específico:
   xdg-open "http://127.0.0.1:55569/?file=caso_de_uso_02.puml"
   ```
   > Se quiser abrir em um navegador específico em vez do padrão do sistema, substitua `xdg-open` por `google-chrome` ou `firefox`.

### 3. Recursos do preview no navegador
- **Atualização automática:** sempre que o arquivo `.puml` for salvo, o navegador atualiza o diagrama automaticamente via SSE.
- **Seletor de diagramas:** lista todos os `.puml` de `docs/diagramas/` no cabeçalho.
- **Zoom:** botões `-`, `100%`, `+` ou `Ctrl + Scroll` do mouse sobre o diagrama.
- **SVG bruto:** botão **Abrir SVG** abre `/svg?file=<arquivo>` em nova aba.
- **Diagnóstico:** erros de sintaxe PlantUML ou indisponibilidade do container são exibidos diretamente na tela.

### 4. Personalização por variáveis de ambiente

Caso alguma porta já esteja ocupada, é possível sobrescrever os padrões sem editar o código:

| Variável | Padrão | Descrição |
| :--- | :--- | :--- |
| `PREVIEW_PORT` | `55569` | Porta do servidor web de preview. |
| `PREVIEW_HOST` | `127.0.0.1` | Host/interface de escuta do preview. |
| `PLANTUML_SERVER` | `http://127.0.0.1:55566` | URL do servidor PlantUML em execução. |

Exemplo:
```bash
PREVIEW_PORT=55570 PLANTUML_SERVER=http://127.0.0.1:55566 node docs/diagramas/preview-server.mjs
```

### 5. Manutenção e encerramento

- **Parar o servidor de preview:** pressione `Ctrl + C` no terminal onde `preview-server.mjs` está rodando.
- **Verificar status e logs do container:**
  ```bash
  docker compose -f docs/diagramas/docker-compose.yml ps
  docker compose -f docs/diagramas/docker-compose.yml logs -f
  ```
- **Derrubar o container Docker:**
  ```bash
  docker compose -f docs/diagramas/docker-compose.yml down
  ```

---

## Anexo: Como configurar e rodar no VS Code

> Como a pasta `.vscode/` é ignorada pelo Git neste projeto, os passos abaixo servem para configurar o editor localmente quando desejar.

### 1. Criar o `.vscode/tasks.json` pela caixa de diálogo do VS Code

1. Pressione **`Ctrl + Shift + P`** para abrir a Paleta de Comandos.
2. Digite **`Tasks: Configure Task`** (em português: `Tarefas: Configurar Tarefa`) e pressione **`Enter`**.
3. Na caixa de diálogo que aparecer, clique em **`Create tasks.json file from template`** (`Criar arquivo tasks.json a partir de modelo`).
4. Selecione a opção **`Others`** (`Outros`).
5. O VS Code vai criar e abrir `.vscode/tasks.json`. Substitua todo o conteúdo pelo JSON abaixo e salve:

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "PlantUML: Subir Docker",
      "type": "shell",
      "command": "docker compose up -d",
      "options": {
        "cwd": "${workspaceFolder}/docs/diagramas"
      },
      "problemMatcher": []
    },
    {
      "label": "PlantUML: Iniciar Preview Server",
      "type": "shell",
      "command": "node",
      "args": ["${workspaceFolder}/docs/diagramas/preview-server.mjs"],
      "dependsOn": ["PlantUML: Subir Docker"],
      "isBackground": true,
      "problemMatcher": [],
      "presentation": {
        "reveal": "silent",
        "panel": "dedicated",
        "clear": true
      }
    },
    {
      "label": "PlantUML: Abrir Preview no Navegador",
      "type": "shell",
      "command": "xdg-open \"http://127.0.0.1:55569/?file=${fileBasename}\"",
      "problemMatcher": [],
      "presentation": {
        "reveal": "never"
      }
    },
    {
      "label": "PlantUML: Derrubar Docker",
      "type": "shell",
      "command": "docker compose down",
      "options": {
        "cwd": "${workspaceFolder}/docs/diagramas"
      },
      "problemMatcher": []
    }
  ]
}
```

### 2. Como executar e encerrar as tasks no VS Code

**Formas de abrir e rodar uma task:**
- **Paleta de Comandos:** pressione `Ctrl + Shift + P`, digite **`Tasks: Run Task`** (`Tarefas: Executar Tarefa`), aperte `Enter` e escolha a task na lista.
- **Atalho rápido (Quick Open):** pressione **`Ctrl + P`** (sem `Shift`) e digite **`task `** (com um espaço no final) para listar as tasks diretamente.
- **Menu superior:** **Terminal → Run Task...**

**Fluxo de uso no editor:**
1. Rode **`PlantUML: Iniciar Preview Server`** uma vez por sessão (ela sobe o container Docker automaticamente antes de iniciar o Node).
2. Deixe a aba do arquivo `.puml` desejado aberta e ativa no editor (isso preenche `${fileBasename}`).
3. Rode **`PlantUML: Abrir Preview no Navegador`**.

**Para encerrar:**
- **Parar o `preview-server.mjs`:** `Ctrl + Shift + P` → **`Tasks: Terminate Task`** (ou clique no ícone de lixeira da aba do terminal dedicada à task).
- **Derrubar o container Docker:** rode a task **`PlantUML: Derrubar Docker`**.

> Se o workspace estiver aberto em uma subpasta (ex.: `docs/diagramas` em vez da raiz do projeto) ou em **Restricted Mode** (*Modo Restrito*), o VS Code não carregará `.vscode/tasks.json`.

### 3. Atalho de teclado opcional (`keybindings.json`)

O VS Code **não** carrega `keybindings.json` de dentro da pasta `.vscode/` do projeto — atalhos são sempre globais do usuário.

1. Pressione `Ctrl + Shift + P` e execute **`Preferences: Open Keyboard Shortcuts (JSON)`**.
2. Adicione a entrada abaixo dentro do array `[ ... ]`:

```json
[
  {
    "key": "ctrl+alt+p",
    "command": "workbench.action.tasks.runTask",
    "args": "PlantUML: Abrir Preview no Navegador",
    "when": "resourceExtname == .puml"
  }
]
```

### 4. Configurações opcionais no `.vscode/settings.json`

- **Atualizar o navegador enquanto digita (sem precisar apertar `Ctrl + S`):**
  ```json
  "files.autoSave": "afterDelay",
  "files.autoSaveDelay": 500
  ```
- **Usar o mesmo container Docker também no preview interno (`Alt + D`) da extensão PlantUML:**
  ```json
  "plantuml.render": "PlantUMLServer",
  "plantuml.server": "http://localhost:55566"
  ```
