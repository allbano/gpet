# Arquitetura de Referência — Portal e Sistema de Gestão do Grupo de Pesquisa

> **Propósito deste documento:** Especificação técnica prescritiva e orientada a contratos para servir de contexto principal a um agente de IA na elaboração e execução do plano de desenvolvimento. Todas as decisões arquiteturais, limites de responsabilidade, contratos de rota/segurança e invariantes descritos aqui devem ser preservados durante a implementação.

---

## 1. Visão Geral e Contexto do Sistema

O sistema atende a um grupo de pesquisa e roda integralmente em **uma única VPS Linux via Docker / Docker Compose**. Atualmente existem dois módulos de backend funcionais, com previsão de expansão modular contínua sem necessidade de criar ou duplicar BFFs (*Backends for Frontend*).

Existem dois perfis de acesso operando sobre os **mesmos dados e módulos de backend**, sem duplicar endpoints de consulta:

1. **Sistema Público (`/`):**
   - Acesso anônimo, exclusivamente de leitura (visualização, consulta, listagem e filtros).
   - Nenhuma interação com funcionalidades de gerenciamento ou mutação de estado.
   - Foco em SEO, baixa latência, proteção contra picos de acesso e superfície de ataque mínima.
2. **Sistema de Administração (`/adm/`):**
   - Acesso autenticado para gerenciamento de conteúdo, agenda do grupo e operações de CRUD nos módulos.
   - Reutiliza os **mesmos endpoints de consulta** (`/api/public/{modulo}/*`) do sistema público para listagens e visualizações, porém com visão expandida (ex.: rascunhos, itens privados/agendados e registros não publicados) determinada pela identidade autenticada.

---

## 2. Stack Tecnológica Fixada

| Camada | Tecnologia | Papel Principal |
|---|---|---|
| **Reverse Proxy de Borda** | **Traefik** | Terminação TLS/ACME (Let's Encrypt) e roteamento HTTP de borda entre frontends e API Gateway. |
| **API Gateway** | **Rust + Pingora** | Orquestração de rotas por módulo (`routes.toml`), enforcement de política por prefixo, verificação de sessão, injeção de token interno assinado, cache de leitura anônima, purge automático pós-escrita e rate limiting. |
| **Backends Modulares e Auth** | **Rust + Axum** | Módulos de domínio (`/public/*` e `/adm/*`) e serviço dedicado de autenticação (`auth-service`), todos isolados em rede Docker interna. |
| **Frontend** | **Angular 22** (Monorepo) | Workspace único com duas aplicações (`public` com SSR/Hybrid Rendering e `admin` como SPA CSR) e uma biblioteca compartilhada (`shared`). |
| **Infraestrutura** | **Docker / Docker Compose** | Orquestração em VPS única com separação estrita entre rede de borda (`edge`) e rede isolada (`internal`). |

---

## 3. Topologia de Rede e Containers

### 3.1. Diagrama de Arquitetura

```mermaid
flowchart TD
    Internet(["Internet / Browsers"]) -->|"HTTPS :443 / HTTP :80"| Traefik["Traefik (Borda TLS/ACME)"]

    subgraph EdgeNet ["Rede Docker: edge"]
        Traefik -->|"/"| PublicWeb["public-web (Angular 22 SSR/Node)"]
        Traefik -->|"/adm/*"| AdminWeb["admin-web (Angular 22 CSR Estático)"]
        Traefik -->|"/api/*"| Gateway["pingora-gateway (Rust / Pingora)"]
        PublicWeb -->|"SSR API fetch (http://pingora-gateway)"| Gateway
    end

    subgraph InternalNet ["Rede Docker: internal (internal: true — sem acesso externo)"]
        Gateway -->|"/api/auth/*"| AuthService["auth-service (Axum)"]
        Gateway -->|"/api/public/module-a/* e /api/adm/module-a/*"| ModuleA["module-a (Axum)"]
        Gateway -->|"/api/public/module-b/* e /api/adm/module-b/*"| ModuleB["module-b (Axum)"]
        AuthService --> DBAuth[("DB / Store Auth")]
        ModuleA --> DBA[("DB Module A")]
        ModuleB --> DBB[("DB Module B")]
    end
```

### 3.2. Invariantes de Rede e Isolamento

1. **Exposição de portas no host:** Apenas o container `traefik` expõe as portas `80` e `443` no host da VPS. Nenhum outro container publica `ports:` para o host.
2. **Rede `edge`:** Contém `traefik`, `public-web`, `admin-web` e `pingora-gateway`.
3. **Rede `internal` (`internal: true`):** Contém `pingora-gateway`, `auth-service`, todos os módulos Axum (`module-a`, `module-b`, futuros módulos) e seus respectivos bancos de dados.
4. **Ponte única controlada:** O `pingora-gateway` é o único componente com interface nas duas redes (`edge` e `internal`).
5. **Proibição de acesso direto aos backends:** Nenhum container frontend (`public-web` ou `admin-web`) pode estar conectado à rede `internal` ou acessar módulos Axum diretamente. Toda chamada de API — inclusive chamadas *server-side* feitas pelo SSR do `public-web` — passa obrigatoriamente pelo `pingora-gateway`.
6. **Invisibilidade dos backends no Traefik:** Módulos Axum, `auth-service` e bancos de dados **nunca** podem possuir labels do Traefik (`traefik.enable=true` é proibido neles).

---

## 4. Contrato de Roteamento (Mesma Origem — Sem CORS)

Toda a aplicação responde sob o mesmo domínio/origem (ex.: `https://grupo.exemplo.edu.br`), eliminando necessidade de CORS entre frontend, gateway e autenticação.

### 4.1. Roteamento de Borda (Traefik)

| Regra de Path (Prioridade) | Destino (Container) | Observações |
|---|---|---|
| `PathPrefix("/api")` (maior prioridade) | `pingora-gateway` | Todo tráfego de API pública, administrativa e auth vai para o Pingora. |
| `PathPrefix("/adm")` | `admin-web` | SPA Angular CSR compilada com `baseHref: "/adm/"`, servida por servidor estático leve (sem Node.js). Fallback SPA para `/adm/index.html`. |
| `PathPrefix("/")` (menor prioridade) | `public-web` | Aplicação Angular 22 SSR/Prerender. |

### 4.2. Roteamento Interno no `pingora-gateway`

A URL externa adota o padrão **nível de acesso primeiro, módulo depois**, permitindo que a política de segurança do gateway seja aplicada por prefixo de forma uniforme para qualquer número de módulos:

| Rota Externa | Upstream Interno | Política no Pingora |
|---|---|---|
| `GET \| HEAD /api/public/{modulo}/{*rest}` | `http://{modulo}:{port}/public/{*rest}` | Acesso anônimo ou autenticado. Qualquer método diferente de `GET`/`HEAD` (`POST`, `PUT`, `PATCH`, `DELETE`) deve ser rejeitado imediatamente com `405 Method Not Allowed`. Aplica rate limit público e cache apenas para anônimos. |
| `* /api/adm/{modulo}/{*rest}` | `http://{modulo}:{port}/adm/{*rest}` | Exige sessão válida com role `adm` (caso contrário `401 Unauthorized` ou `403 Forbidden`). Exige validação anti-CSRF em métodos mutáveis. Sem cache; dispara purge de cache do módulo em respostas `2xx` de escrita. |
| `* /api/auth/{*rest}` | `http://auth-service:{port}/{*rest}` | Endpoints de `login`, `logout`, `refresh` e `me`. Rate limit mais restritivo por IP para proteção contra brute-force. Sem cache. |

### 4.3. Tabela Declarativa de Módulos (`routes.toml`)

O `pingora-gateway` não deve hardcodar módulos no código-fonte. O mapeamento deve residir em um arquivo declarativo `routes.toml` (suportando recarregamento ou restart limpo) para que adicionar um terceiro ou quarto módulo exija apenas uma nova entrada de configuração:

```toml
[gateway]
listen_addr = "0.0.0.0:8080"
auth_upstream = "auth-service:3000"
default_connect_timeout_ms = 2000
default_read_timeout_ms = 10000

[modules.agenda]
upstream = "module-a:3001"
health_check_path = "/healthz"
public_cache_ttl_secs = 60

[modules.publicacoes]
upstream = "module-b:3002"
health_check_path = "/healthz"
public_cache_ttl_secs = 300
```

---

## 5. Contrato de Identidade, Sessão e Visibilidade ("Mesma Consulta, Visões Diferentes")

Para não duplicar endpoints `GET` entre `/public` e `/adm`, o **endpoint de consulta é único**, mas o nível de visibilidade dos dados retornados depende da identidade verificada pelo gateway e validada pelo backend.

### 5.1. Sessão no Browser e Proteção CSRF

- **Cookie de Sessão:** Emitido pelo `auth-service` (via `/api/auth/login`) com os atributos:
  - `HttpOnly; Secure; SameSite=Strict; Path=/`
  - *Nota crítica sobre `Path=/`:* O cookie usa `Path=/` (e não `Path=/adm`) para que o browser do administrador envie automaticamente a sessão tanto nas chamadas a `/api/adm/*` quanto nas chamadas de consulta reaproveitadas em `/api/public/*`.
- **Proteção Anti-CSRF:** Como o browser envia cookies automaticamente na mesma origem, todas as requisições mutáveis (`POST`, `PUT`, `PATCH`, `DELETE`) para `/api/adm/*` e `/api/auth/logout` exigem validação anti-CSRF (ex.: padrão *Double-Submit Cookie* com header `X-CSRF-Token` pareado ao cookie legível `csrf_token`, validado no Pingora ou no `auth-service`).
- **Armazenamento no Cliente:** Tokens JWT ou de sessão **nunca** devem ser armazenados em `localStorage` ou `sessionStorage`.

### 5.2. Fluxo Anti-Spoofing e Token Interno no Pingora

Em toda requisição recebida no `request_filter` do Pingora:

1. **Remoção obrigatória (Anti-Spoofing):** O Pingora **sempre remove** o header `x-internal-token` (case-insensitive) vindo do cliente externo antes de qualquer processamento.
2. **Verificação local de sessão:** O Pingora lê o cookie de sessão e valida a assinatura/integridade **localmente** (usando chave pública Ed25519 ou segredo compartilhado do `auth-service`), evitando uma chamada de rede extra ao `auth-service` por requisição.
3. **Enforcement por escopo:**
   - Se a rota for `/api/adm/*` e não houver sessão válida com role `adm`: abortar com `401` (sem sessão) ou `403` (sem permissão).
   - Se a rota for `/api/public/*`: permite seguir com `ctx.identity = None` (anônimo) ou `ctx.identity = Some(Identity)` (autenticado).
4. **Injeção de identidade assinada:** No `upstream_request_filter`, se `ctx.identity` existir, o Pingora assina um JWT interno de curta duração (**Ed25519**, TTL entre `30s` e `60s`, claims: `sub`, `roles`, `iat`, `exp`) e o injeta no header `x-internal-token`.

### 5.3. Contrato nos Módulos Axum (Defesa em Profundidade)

Os módulos Axum **não devem confiar apenas no isolamento de rede**. Todo módulo deve importar um crate interno compartilhado (ex.: `internal-auth`) contendo a chave pública Ed25519 do gateway e dois extratores Axum:

1. **`OptionalIdentity` (para rotas `/public/*`):**
   - Ausência de `x-internal-token`: consulta aplica filtro estrito de visibilidade pública (ex.: `WHERE visibility = 'public' AND status = 'published'`).
   - Presença de `x-internal-token` **inválido ou expirado**: retornar `401 Unauthorized` (não fazer fallback silencioso para anônimo quando um token inválido é apresentado).
   - Presença de `x-internal-token` **válido** com role `adm`: consulta retorna visão expandida (incluindo rascunhos, itens privados e filtros administrativos).
2. **`RequireAdminIdentity` (para rotas `/adm/*`):**
   - Exige `x-internal-token` presente, com assinatura Ed25519 válida, não expirado e contendo a role `adm`. Caso contrário, rejeita com `401`/`403`.

---

## 6. Estratégia de Cache e Invalidação Automática no Pingora

O cache reside no `pingora-gateway` (usando `moka` em memória para simplicidade e previsibilidade em VPS única, ou `pingora-cache` se adequado).

### 6.1. Regras Obrigatórias de Cache (Anti-Cache-Poisoning)

1. **Somente respostas anônimas são cacheadas:** O cache só pode ser lido e gravado quando **todas** as condições forem verdadeiras:
   - Escopo é `Public` (`/api/public/{modulo}/*`);
   - Método é `GET` (ou `HEAD`);
   - `ctx.identity.is_none()` (requisição **estritamente anônima**, sem sessão válida);
   - Status retornado pelo upstream é `200 OK`;
   - Upstream não enviou `Cache-Control: no-store` ou `private`.
2. **Bypass autenticado obrigatório:** Qualquer requisição com `ctx.identity.is_some()` (ex.: administrador acessando `/api/public/agenda/eventos`) **nunca** lê do cache e **nunca** grava no cache. Isso impede o vazamento de rascunhos/itens privados para usuários anônimos.
3. **Normalização da chave de cache:**
   - Chave composta por: `modulo` + `path` normalizado + `query_params` **ordenados lexicograficamente** (ex.: `?b=2&a=1` e `?a=1&b=2` geram a mesma chave).
   - Parâmetros irrelevantes ou desconhecidos devem ser rejeitados ou ignorados conforme contrato de paginação/filtros para evitar explosão de cardinalidade no cache.

### 6.2. Invalidação (Purge) Automática em Escritas

Como toda escrita do painel administrativo passa pelo `pingora-gateway`, a invalidação de cache é feita diretamente pelo gateway sem necessidade de Redis pub/sub ou webhooks:

- **Gatilho:** Na finalização da resposta (`response_filter` ou `logging`), se a requisição pertencer ao escopo `/api/adm/{modulo}/*`, o método HTTP for mutável (`POST`, `PUT`, `PATCH`, `DELETE`) e o status da resposta do upstream for `2xx` (`200..300`):
  - O Pingora executa `cache.purge_module(modulo)` (invalidando todas as entradas cacheadas com prefixo `/api/public/{modulo}/`).
- **Resultado:** Conteúdos criados, editados ou removidos no `/adm/` refletem imediatamente no portal público `/`, mantendo TTLs altos para leitura sem servir dados obsoletos.

---

## 7. Arquitetura do Monorepo Angular 22

O frontend é organizado em um **único workspace Angular 22** com três projetos:

```text
web/
├── angular.json
├── package.json
└── projects/
    ├── shared/   # Biblioteca compartilhada (models, PublicQueryService, UI base)
    ├── public/   # Aplicação pública (/) — SSR / Hybrid Rendering
    └── admin/    # Aplicação administrativa (/adm/) — SPA (CSR puro)
```

### 7.1. Responsabilidades por Projeto

- **`projects/shared` (Library):**
  - DTOs / interfaces TypeScript compartilhadas entre público e admin.
  - Serviços HTTP de consulta exclusivamente para `/api/public/{modulo}/*` (ex.: `PublicAgendaService`, `PublicCatalogService`), reutilizados por ambos os apps.
  - Componentes de UI reutilizáveis puramente visuais, pipes e diretivas sem dependência de rotas ou estado administrativo.
- **`projects/public` (Application — `/`):**
  - Configurada com **Angular 22 SSR / Hybrid Rendering** (`@angular/ssr`).
  - Estratégia de renderização por rota:
    - `RenderMode.Prerender`: páginas institucionais estáticas (ex.: Sobre, Linhas de Pesquisa, Contato).
    - `RenderMode.Server`: páginas públicas dinâmicas que dependem de SEO (ex.: detalhes de publicações, eventos, projetos).
    - `RenderMode.Client`: telas de busca/filtragem interativa pesada onde SSR por query string não agrega valor.
  - Consome **exclusivamente** `/api/public/*`.
  - No ambiente de servidor (SSR Node), as requisições HTTP devem usar uma URL base configurável via variável de ambiente apontando para `http://pingora-gateway:8080` (na rede `edge`), enquanto no browser usam caminho relativo `/api/public/...`.
- **`projects/admin` (Application — `/adm/`):**
  - Configurada como **SPA pura (CSR)**, sem SSR e sem container Node em runtime.
  - Build compilado com `baseHref: "/adm/"` e servido como arquivos estáticos (ex.: Nginx Alpine mínimo ou Caddy estático com fallback para `/adm/index.html`).
  - Reutiliza os serviços de consulta de `projects/shared` (`/api/public/*`) — o browser envia o cookie de sessão automaticamente (`Path=/`) e recebe a visão administrativa dos dados.
  - Implementa serviços de mutação (`/api/adm/*`), fluxo de autenticação (`/api/auth/*`), envio do header `X-CSRF-Token`, guards de rota e telas de CRUD.

### 7.2. Invariante de Isolamento de Bundle

Código de CRUD, formulários de gestão, guards administrativos, modelos exclusivos de escrita e chamadas a `/api/adm/*` ou `/api/auth/*` devem residir **estritamente** em `projects/admin`. Eles **nunca** podem ser colocados em `projects/shared` nem importados por `projects/public`, garantindo que o bundle público não exponha rotas, contratos administrativos ou código morto.

---

## 8. Estrutura de Diretórios Sugerida

```text
portal-pesquisa/
├── ARCHITECTURE.md
├── infra/
│   ├── docker-compose.yml        # Define redes 'edge' e 'internal' (internal: true) e serviços
│   ├── .env.example              # Variáveis de domínio, chaves Ed25519, secrets e DSNs
│   └── traefik/
│       └── traefik.yml           # Entrypoints 80/443, ACME/TLS, provider Docker
├── gateway/                      # Crate Rust (Pingora API Gateway)
│   ├── Cargo.toml
│   ├── routes.toml               # Tabela declarativa de módulos e TTLs
│   └── src/
│       ├── main.rs
│       ├── config.rs             # Leitura/validação de routes.toml
│       ├── auth.rs               # Verificação de cookie de sessão + assinatura Ed25519
│       ├── cache.rs              # Cache anônimo (moka) + normalização + purge por módulo
│       └── proxy.rs              # Implementação ProxyHttp (anti-spoof, roteamento, rate limit)
├── services/
│   ├── internal-auth/            # Crate Rust compartilhado entre gateway e módulos Axum
│   │   ├── Cargo.toml
│   │   └── src/lib.rs            # Claims, signer/verifier Ed25519, extratores Axum
│   ├── auth-service/             # Serviço Axum de login/logout/sessão/CSRF
│   ├── module-a/                 # Módulo Axum existente (/public/*, /adm/*, /healthz)
│   └── module-b/                 # Módulo Axum existente (/public/*, /adm/*, /healthz)
└── web/                          # Workspace Angular 22
    ├── angular.json
    ├── package.json
    └── projects/
        ├── shared/
        ├── public/
        └── admin/
```

> **Nota para módulos já existentes:** Caso os dois módulos de backend já existam em repositórios separados, basta integrá-los ao contrato consumindo o crate `internal-auth` (via Git ou workspace path) e expondo as rotas sob `/public/*`, `/adm/*` e `/healthz` na rede Docker `internal`.

---

## 9. Requisitos Não-Funcionais, Segurança e Limites

1. **Proteção de Consultas Públicas:**
   - Todos os endpoints de listagem em `/public/*` devem exigir paginação com um teto rígido de `page_size` (ex.: padrão `20`, máximo `50` ou `100`).
   - Parâmetros de ordenação e filtro devem ser validados por *allowlist* (enum/struct tipada no Axum) e apoiados por índices no banco de dados.
2. **Rate Limiting em Lugar Único:**
   - Configurar rate limiting **exclusivamente no `pingora-gateway`** (usando `pingora-limits` ou estrutura equivalente por IP real extraído de `X-Forwarded-For` confiável vindo do Traefik). Não duplicar rate limits equivalentes no Traefik para evitar bloqueios inconsistentes.
   - Perfis recomendados:
     - `/api/auth/login`: limite estrito (ex.: 5–10 req/min por IP) contra força bruta.
     - `/api/public/*`: limite moderado por IP para proteção contra scraping abusivo.
     - `/api/adm/*`: limite amplo para usuários autenticados.
3. **Health Checks e Resiliência:**
   - Todo módulo Axum e o `auth-service` devem expor `GET /healthz` retornando `200 OK`.
   - O `pingora-gateway` deve configurar `pingora-load-balancing` (ou health check periódico) e timeouts explícitos de conexão e leitura para que a queda de um módulo não trave o gateway nem os demais módulos.
4. **Limites de Payload:**
   - Aplicar limites explícitos de tamanho de corpo de requisição (`DefaultBodyLimit` no Axum e checagem de `Content-Length` no Pingora) diferenciando JSON de eventual upload de arquivos no `/adm/`.
5. **Cabeçalhos de Segurança:**
   - Traefik deve aplicar `HSTS`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` e `X-Frame-Options` na borda.

---

## 10. Restrições e Anti-Padrões para o Agente de IA ("DO NOT")

- **NÃO** duplique endpoints de consulta (`GET`) em `/adm/*` para dados que já existem em `/public/*`. O fluxo padrão é reutilizar `/api/public/{modulo}/*` com identidade autenticada para expandir a visibilidade.
- **NÃO** exponha módulos Axum, `auth-service` ou bancos de dados no Traefik ou em portas do host.
- **NÃO** confie apenas no firewall/rede interna nos backends: os módulos Axum **devem** validar a assinatura Ed25519 do header `x-internal-token`.
- **NÃO** armazene nem sirva respostas do cache no Pingora quando a requisição tiver identidade autenticada (`ctx.identity.is_some()`), sob risco de vazamento de rascunhos/dados privados (*cache poisoning*).
- **NÃO** armazene tokens JWT de sessão em `localStorage` ou `sessionStorage` no Angular; utilize exclusivamente cookies `HttpOnly; Secure; SameSite=Strict` com proteção anti-CSRF.
- **NÃO** implemente agregação complexa ou regras de negócio entre múltiplos módulos dentro do `pingora-gateway`. O Pingora atua estritamente como API Gateway (roteamento, política de acesso, cache e rate limit). Se uma tela futura exigir composição entre módulos A e B, crie um endpoint/serviço compositor em Axum.
- **NÃO** coloque código administrativo, guards de `/adm`, formulários de CRUD ou chamadas a `/api/adm/*` dentro de `projects/shared` ou `projects/public`.
- **NÃO** execute SSR (Node.js) para o `admin-web`; `/adm/` deve ser apenas SPA estático (CSR).

---

## 11. Ordem Recomendada de Implementação (Fases para o Plano de Desenvolvimento)

Ao gerar o plano de implementação detalhado a partir desta arquitetura, o agente deve estruturar o trabalho na seguinte ordem incremental e verificável:

1. **Fase 1 — Contrato de Identidade (`internal-auth` + `auth-service`):**
   - Criar o crate `internal-auth` com geração/validação de JWT Ed25519 e extratores Axum (`OptionalIdentity` e `RequireAdminIdentity`).
   - Implementar `auth-service` mínimo com `login`, `logout`, `me`, emissão de cookie `HttpOnly` (`Path=/`) e token CSRF.
2. **Fase 2 — Adaptação dos Módulos Axum Existentes:**
   - Padronizar os dois módulos funcionais para expor `/public/*`, `/adm/*` e `/healthz`.
   - Aplicar `OptionalIdentity` nos handlers `/public/*` (filtrando `published/public` para anônimos e visão completa para `adm`) e `RequireAdminIdentity` em `/adm/*`.
3. **Fase 3 — `pingora-gateway`:**
   - Implementar leitura de `routes.toml`, remoção incondicional de `x-internal-token` externo, validação local do cookie de sessão, checagem CSRF em mutações, injeção do token interno assinado, bloqueio `405` para escritas em `/api/public/*`, rate limiting, cache para anônimos com normalização de query params e purge por prefixo em respostas `2xx` de `/api/adm/*`.
4. **Fase 4 — Workspace Angular 22:**
   - Configurar workspace com `projects/shared` (DTOs + `PublicQueryService`), `projects/public` (Hybrid Rendering/SSR apontando no servidor para o gateway interno) e `projects/admin` (CSR com `baseHref: "/adm/"`, login, CSRF e CRUD).
5. **Fase 5 — Infraestrutura Docker + Testes End-to-End de Segurança e Cache:**
   - Configurar `docker-compose.yml` com redes `edge` e `internal` (`internal: true`) e labels do Traefik.
   - Validar obrigatoriamente por testes automatizados/smoke tests:
     - Tentativa de spoofing enviando `x-internal-token` forjado externamente é ignorada/bloqueada;
     - `POST/PUT/DELETE` em `/api/public/*` retorna `405`;
     - Acesso anônimo a `/api/adm/*` retorna `401`;
     - Requisição autenticada a `/api/public/*` não lê nem popula o cache anônimo;
     - Escrita `2xx` em `/api/adm/{modulo}/*` invalida imediatamente o cache de `/api/public/{modulo}/*`;
     - Módulos Axum são inacessíveis diretamente fora da rede `internal`.
