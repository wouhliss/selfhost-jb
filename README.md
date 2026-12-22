# selfhost-jb

Self-hosted **DNS + web host** for serving a **private PS5 "User's Guide"
WebKit override** on your own LAN.

The PS5's **User's Guide** (Settings → *User's Guide, Health & Safety, and
Other Information*) opens a WebKit browser that loads a page from a remote
host. This tool lets you run your **own** DNS resolver and web server so that,
when the console looks up that host, it reaches a page **you** serve on your
local network instead — entirely self-hosted, with no third-party server in
the loop.

It is **infrastructure only**: a DNS redirector plus a static web host and a
control panel. It ships a harmless "override active" landing page and does
**not** include, download, or run any exploit. You supply whatever content you
put in `payloads/`.

```
┌─────────┐   DNS: what is manuals.playstation.net?   ┌──────────────────┐
│  PS5    │ ────────────────────────────────────────▶ │  selfhost-jb     │
│ (WebKit)│ ◀──────────  it's 192.168.x.y  ────────── │  DNS  (udp/53)   │
│         │                                            │                  │
│         │   HTTP GET /  (User's Guide opens)         │  Web  (tcp/80)   │
│         │ ────────────────────────────────────────▶ │  serves payload  │
│         │ ◀──────────  your page  ───────────────── │                  │
└─────────┘                                            │  Admin (tcp/8080)│
   normal internet ◀── forwarded to upstream DNS ────▶ └──────────────────┘
```

## Features

- **Forwarding DNS server** — overrides only the host(s) you configure and
  transparently forwards every other query upstream, so the console keeps full
  internet access and still passes its connection test. A `catchall` mode is
  available for isolated/offline setups.
- **Static payload host** — serves the selected folder from `payloads/` with
  correct MIME types (`.wasm`, `.bin`, images…), `no-store` caching, permissive
  CORS, and SPA-style `index.html` fallback.
- **Web control panel** — pick the overridden hosts, the resolved IP, and the
  active payload; see the exact DNS address to enter on the console; and watch
  a **live request log** (every DNS hit and HTTP request, with User-Agent) to
  confirm the console connected.
- **Zero dependencies** — pure Node.js (≥18). No `npm install` needed.

## Requirements

- A machine on the **same LAN** as the console (a mini-PC, NAS, Raspberry Pi,
  your laptop…).
- **Node.js 18+**.
- The machine must accept inbound **udp/53** and **tcp/80** (open the firewall).
- Ports 53 and 80 are privileged — see [Running without root](#running-without-root).

## Quick start

```bash
git clone <this-repo> selfhost-jb && cd selfhost-jb

# Allow Node to bind ports 53 + 80 without root (run once):
sudo ./scripts/setup-ports.sh

npm start
```

On start it prints a banner with the **IP to set as the console's Primary DNS**
and the **admin dashboard URL**. Open the dashboard:

```
http://<server-ip>:8080
```

### Point the console at it

1. **Settings → Network → Settings → Set Up Internet Connection**.
2. Choose your network → **Advanced Settings** (or *Custom*).
3. **DNS Settings → Manual**.
4. **Primary DNS** = the server IP from the banner / dashboard.
   Leave **Secondary DNS** blank (or `0.0.0.0`).
5. Save and **test the connection** — it should pass (other queries are
   forwarded upstream).
6. Open **Settings → User's Guide, Health & Safety, and Other Information →
   User's Guide**. The WebKit browser now loads your payload.

Watch the **Live requests** panel in the dashboard — you'll see the DNS
override hit, then the HTTP request from the console's browser.

## Configuring the override host

The default overridden host is `manuals.playstation.net`. **The exact host the
User's Guide loads can vary by firmware and region** — if your console doesn't
land on your page, watch the live log while opening the User's Guide to see
which host it actually queries, then add that host in the dashboard (one per
line; a `*.` prefix matches subdomains).

Settings persist to `config/runtime.json` (git-ignored); `config/default.json`
holds the shipped defaults.

## Payloads

Drop your content in a folder under `payloads/` and select it in the
dashboard. See [`payloads/README.md`](payloads/README.md). The project ships
only the benign `payloads/default/` page.

## Running without root

Ports 53 and 80 require privileges. Options:

- **Capability (recommended):** `sudo ./scripts/setup-ports.sh` grants
  `cap_net_bind_service` to the Node binary. Re-run after a Node upgrade.
- **systemd:** use [`scripts/selfhost-jb.service`](scripts/selfhost-jb.service),
  which sets `AmbientCapabilities=CAP_NET_BIND_SERVICE`.
- **Custom ports / testing:** set env vars to use unprivileged ports:
  ```bash
  SHJB_DNS_PORT=5353 SHJB_WEB_PORT=8080 SHJB_ADMIN_PORT=8081 npm start
  ```
  (The console can only be pointed at DNS port 53, so custom ports are for
  local testing. `SHJB_TARGET_IP` and `SHJB_HOST` are also honoured.)

## Configuration reference (`config/default.json`)

| Key | Meaning |
| --- | --- |
| `dns.mode` | `selective` (override listed hosts, forward the rest) or `catchall` (resolve everything to this server). |
| `dns.overrideHosts` | Hosts to redirect to this server. Exact or `*.`-prefixed. |
| `dns.upstream` | Upstream resolvers for forwarded queries (tried in order). |
| `dns.ttl` | TTL (seconds) returned on override answers. |
| `dns.targetIp` | IP that overridden hosts resolve to. Defaults to the detected LAN IP. |
| `payload.root` / `payload.active` | Payload directory and the active subfolder. |
| `*.port` / `*.host` | Listen ports/addresses for DNS, payload and admin servers. |

## How it works

- `src/dns/` — a UDP DNS server. It parses only the first question to decide
  override vs forward, builds an A answer (or AAAA NODATA, so clients fall back
  to IPv4) for overridden names, and relays everything else to an upstream
  resolver verbatim.
- `src/web/payloadServer.js` — the static host the console reaches.
- `src/web/adminServer.js` + `public/` — the dashboard and its JSON API
  (`/api/state`, `/api/config`, `/api/restart`, `/api/logs/stream`).

## Scope & responsible use

This project is for running software on **hardware you own**, within your own
network. It is a generic DNS-redirect + static-host tool: it contains no
exploit and fetches nothing. Serve only payloads you are authorised to run.
You are responsible for how you use it, and for complying with the terms and
laws that apply to you.

## License

MIT.
