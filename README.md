# selfhost-jb

Self-hosted **DNS + web host** for serving a **private PS5 "User's Guide"
WebKit override** on your own LAN.

The PS5's **User's Guide** (Settings → *User's Guide, Health & Safety, and
Other Information*) opens a WebKit browser that loads a page from a remote
host. This tool lets you run your **own** DNS resolver and web server so that,
when the console looks up that host, it reaches a page **you** serve on your
local network instead — entirely self-hosted, with no third-party server in
the loop.

Out of the box it ships the
[**ElNino**](https://github.com/BreadJS/elnino) PS5 jailbreak chain
(by **BreadJS**, **Ascend** & **GK1899**) as the default payload — supporting
firmwares **14.00 – 14.42** via the FontRanges WebKit exploit. After the
jailbreak succeeds, the built-in **payload chain** pushes the **Payload
Manager** (and any other ELFs you configure) to the console's ELF loader
automatically.

```
┌─────────┐   DNS: what is manuals.playstation.net?   ┌──────────────────┐
│  PS5    │ ────────────────────────────────────────▶ │  selfhost-jb     │
│ (WebKit)│ ◀──────────  it's 192.168.x.y  ────────── │  DNS  (udp/53)   │
│         │                                            │                  │
│         │   HTTPS GET /  (User's Guide opens)        │  Web  (tcp/443)  │
│         │ ────────────────────────────────────────▶ │  serves payload  │
│         │ ◀────  your page (self-signed TLS)  ────── │  (self-signed)   │
└─────────┘                                            │  Admin (tcp/8053)│
   normal internet ◀── forwarded to upstream DNS ────▶ └──────────────────┘
```

## Features

- **Forwarding DNS server** — overrides only the host(s) you configure and
  transparently forwards every other query upstream, so the console keeps full
  internet access and still passes its connection test. A `catchall` mode is
  available for isolated/offline setups.
- **PlayStation block list** — answers a configurable set of hosts with
  `NXDOMAIN` so the console can't reach them. The default **cuts the console off
  from Sony entirely** (updates, downloads, store, sign-in, community, CDNs) —
  the overridden User's Guide host still works, so the console reaches your
  payload but nothing else phones home, and in particular it **can't pull a
  firmware update** (remember: the PS5 **can't be downgraded**). PSN/online play
  won't work while this DNS is set — expected for an isolated jb host. A narrower
  "block updates only, keep PSN working" list is documented too. See
  [Blocking PlayStation servers](#blocking-playstation-servers).
- **Static payload host** — serves the selected folder from `payloads/` with
  correct MIME types (`.wasm`, `.bin`, images…), `no-store` caching, permissive
  CORS, and SPA-style `index.html` fallback.
- **Post-jb payload chain** — after the jailbreak page runs, automatically
  push one or more **ELF payloads** to the console's ELF loader (default
  `tcp/9021`). Put the steps in the **order** you want and set **per-step
  timings** (wait before / wait after), or make a step **wait until a payload
  is actually listening on a port** before continuing. Console IP is
  auto-detected; progress shows on the TV and in the dashboard. See
  [Chaining payloads after the jb](#chaining-payloads-after-the-jb).
- **Web control panel** — pick the overridden hosts, the resolved IP, and the
  active payload; **upload ELF payloads**; build the payload chain; see the
  exact DNS address to enter on the console; and watch a **live request log**
  (every DNS hit and HTTP request, with User-Agent) to confirm the console
  connected.
- **Zero dependencies** — pure Node.js (≥18). No `npm install` needed.

## Requirements

- A machine on the **same LAN** as the console (a mini-PC, NAS, Raspberry Pi,
  your laptop…).
- **Node.js 18+**.
- The machine must accept inbound **udp/53** and **tcp/443** (open the firewall).
- `openssl` on `PATH` (used once to generate the payload host's self-signed
  TLS cert; or supply your own — see [Configuring the override host](#configuring-the-override-host)).
- Ports 53 and 443 are privileged — see [Running without root](#running-without-root).

## Quick start

```bash
git clone <this-repo> selfhost-jb && cd selfhost-jb

# Allow Node to bind ports 53 + 443 without root (run once):
sudo ./scripts/setup-ports.sh

npm start
```

On start it prints a banner with the **IP to set as the console's Primary DNS**
and the **admin dashboard URL**. Open the dashboard:

```
http://<server-ip>:8053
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
override hit, then the HTTPS request from the console's browser.

## Configuring the override host

The default overridden hosts are `manuals.playstation.net` and
`manuals.playstation.com` — these are what the User's Guide loads, and they
mirror the `manuals.playstation` match the canonical
[`idlesauce/PS5-Exploit-Host`][idlesauce] uses. **The exact host can vary by
firmware and region** — if your console doesn't land on your page, watch the
live log while opening the User's Guide to see which host it actually queries,
then add that host in the dashboard (one per line; a `*.` prefix matches
subdomains).

### HTTPS and the certificate prompt

The User's Guide loads the overridden host over **HTTPS**, so the payload host
serves **TLS on port 443** (not plain HTTP). The certificate is **self-signed**
— generated automatically on first start (requires the `openssl` command) and
stored at `config/tls/cert.pem` / `key.pem` (git-ignored). Because it isn't a
trusted CA, **the console shows a one-time "untrusted certificate" prompt the
first time the page loads — accept it** and your payload loads. To supply your
own certificate instead, point `payload.tls.certFile` / `keyFile` at it and set
`payload.tls.autoGenerate` to `false`.

Settings persist to `config/runtime.json` (git-ignored); `config/default.json`
holds the shipped defaults.

## Blocking PlayStation servers

In **selective** mode, any host in the **block list** is answered with
`NXDOMAIN` ("no such domain") instead of being forwarded upstream, so the
console simply can't reach it. Edit the list in the dashboard (**Blocked hosts**,
one host per line; a `*.` prefix matches subdomains only) or in
`config/default.json` under `dns.blockHosts`.

### Default: full isolation

The shipped default blocks **every PlayStation / PSN / Sony-account server** —
updates, downloads, store, sign-in, community, STUN, the web APIs and the Akamai
CDNs — by listing the apex domains (`playstation.com`, `playstation.net`,
`playstation.org`, `psndl.net`, which cover all of their subdomains), the
regional domains (`playstation.com.cn`, `.br`, …), the account-identity and
cloud/Remote-Play apexes (`sonyentertainmentnetwork.com`, `gaikai.com`,
`playstation-cloud.net`, `playstation-cloud.com`, legacy `scea.com`) and the
Sony/Akamai hosts (`ribob01.net`, `sony.akadns.net`, `a192.d.akamai.net`). The
core of the list mirrors the `domains.all` preset of
[`luci-app-ps5block`][ps5block]; the extra Sony apexes are the ones the canonical
[`idlesauce/PS5-Exploit-Host`][idlesauce] blocks by default (any host containing
`playstation`, `sonyentertainmentnetwork` or `scea`).

If you suspect your console reaches a Sony host that isn't covered, watch the
dashboard's live request log (or a `pihole -t` / AdGuard query log) while it
boots, signs in and opens the store, and add any new apex that appears.

The overridden **User's Guide host still works** — `overrideHosts` wins over
`blockHosts` — so the console reaches your payload while nothing else phones
home, and in particular it can't pull a firmware update (the PS5 **can't be
downgraded**).

> **Expected side effect:** because PSN is blocked, the console's **connection
> test will fail** and online play / the store won't work while this is the
> console's DNS. That's the point of an isolated jb host. To restore PSN, point
> the console's DNS back to normal, or empty the block list.
>
> This default assumes **only the console** uses this resolver (set it as the
> console's Primary DNS, not your whole LAN's), since `a192.d.akamai.net` and
> `sony.akadns.net` are shared Akamai/Sony infrastructure.

### Alternative: block updates only, keep PSN working

If you'd rather leave PSN, the store and online games working and block **only
firmware updates**, replace the list with the PS5 + PS4 update *download*
servers. PlayStation update hosts follow
`<d|f|h><region>01.ps{4,5}.update.playstation.net`:

| prefix | purpose                         | block? |
| :----: | :------------------------------ | :----: |
| `d`    | **download** the update image   | **yes**  |
| `f`    | update **list** / version check | no     |
| `h`    | release-notes / EULA pages      | no     |

So block `d<region>01.ps5.update.playstation.net` and the PS4 equivalents
(region = 2 letters: `us`, `eu`, `jp`, `uk`, `au`, `br`, `cn`, `hk`, `kr`,
`mx`, `ru`, `sa`, `tw`), plus the update CDNs
`update.playstation.{net,org}.edgesuite.net`. Leave the `f…` update-list servers
and the parent `update.playstation.net` **reachable** — the PSN connection test
looks them up, and `NXDOMAIN` there makes it fail with **NW-102312-9**. The
console then sees an update exists but can't download it, while everything else
keeps working.

> Precedence: `overrideHosts` wins over `blockHosts` if a name is in both. In
> **catchall** mode every address lookup already resolves to this server, so the
> block list isn't consulted.

### References

- [`dyadf/luci-app-ps5block`][ps5block] — OpenWrt package that blocks PS5
  update servers; source of the domain lists and the `d`/`f`/`h` naming scheme
  and the NW-102312-9 caveat.
- [`idlesauce/PS5-Exploit-Host`][idlesauce] — the canonical self-host tool; its
  `fakedns` redirects `manuals.playstation.net` and blocks PlayStation / Sony
  domains by default.
- [`BreadJS/elnino`][elnino] — the bundled WebKit jailbreak chain (firmwares
  14.00 – 14.42).
- [Al-Azif's DNS-block FAQ][alazif] — why most published PlayStation blocklists
  over-block CDNs, and the case for selective blocking.

[ps5block]: https://github.com/dyadf/luci-app-ps5block
[idlesauce]: https://github.com/idlesauce/PS5-Exploit-Host
[elnino]: https://github.com/BreadJS/elnino
[alazif]: https://gist.github.com/Al-Azif/6982e30a9653f48c88d0f5a6a8778d05

## Payloads

Drop your content in a folder under `payloads/` and select it in the
dashboard. See [`payloads/README.md`](payloads/README.md). The project ships
the **ElNino** jailbreak chain in `payloads/default/` and the **Payload
Manager v0.6.6** ELF in `payloads/elf/`. Add more ELF payloads to
`payloads/elf/` and configure the chain order in the dashboard.

## Chaining payloads after the jb

The flow a PS5 host usually needs is **two stages**: first the browser page
runs the WebKit + kernel exploit (the "jb"), then — once the console's **ELF
loader** is listening — one or more **ELF payloads** are pushed to it. This
app automates that second stage.

```
 ┌── stage 1 ──────────────┐     ┌── stage 2 (the chain) ───────────────────┐
 │ console loads jb page   │     │ host → console ELF loader (tcp/9021)      │
 │ WebKit + kernel exploit │ ──▶ │ ELF #1 ─(delay)─ ELF #2 ─(delay)─ …       │
 │ ELF loader comes up     │     │ (ordered, with configurable gaps)         │
 └─────────────────────────┘     └───────────────────────────────────────────┘
        signals "ready" ──────────────┘
```

### 1. Add your ELF payloads

Two ways:

- **From the dashboard:** in the **Payload chain** panel click **⬆ Upload ELF…**
  and pick a `.elf`/`.bin`. It's saved into `payloads/elf/` and appears in the
  step pickers right away (max 64 MB).
- **By hand:** drop the `.elf` (or `.bin`) files into `payloads/elf/`
  (git-ignored).

See [`payloads/elf/README.md`](payloads/elf/README.md).

### 2. Build the chain

In the dashboard's **Payload chain** panel, add steps in the order they should
run and set their timings. Reorder with ↑/↓, toggle each on/off, and remove
with ✕. Step types:

- **ELF payload** — pick a file from `payloads/elf/`.
- **delay** — just wait N ms.
- **wait for port** — block until the console starts listening on a port
  (up to a timeout), then continue.
- **redirect** — navigate the console's browser to another URL.

Every step (except plain *delay*) has two timing fields:

- **wait before (ms)** — pause before the step runs.
- **wait after (ms)** — settle time after the step. **This is the "this
  payload has to finish loading before the next one" case** — e.g. a loader or
  daemon that needs ~8 s to come up.

Set the **ELF loader port** (default `9021`), the default **delay between
payloads** (used when an ELF step has no explicit *wait after*), and whether to
**stop on the first error**. If your loader expects a 4-byte size header
instead of a raw stream, switch **Length prefix** to *4-byte size*.

#### "Load this one first and give it time"

Two ways to make the chain wait for a slow first payload before sending the
next:

1. **Fixed settle time** — set **wait after** on that ELF step (e.g. `8000`).
   Simple, but you're guessing how long it takes.
2. **Wait until it's actually up** (more reliable) — give the ELF step a
   **wait for port** (the port that payload opens once running) and a timeout,
   or insert a separate **wait for port** step after it. The chain proceeds the
   instant the console accepts a connection on that port, and errors out if it
   never does.

Example order:

```
1. ELF  loader.elf     wait for port 9021 (≤30s)   ← send, then block until it's listening
2. ELF  app.elf        wait after 2000ms           ← now push the next payload
```

### 3. Make the jb page signal "ready"

The host only pushes the chain once the jb says the ELF loader is up. Add the
drop-in script to the **end** of your jb page:

```html
<script src="/__chain/autochain.js" data-ready-after="2500"></script>
```

- `data-ready-after="<ms>"` signals ready that many ms after the page loads.
- Or omit it and call `SelfhostChain.ready()` from your own code at the exact
  moment the exploit has finished and the loader is listening (more reliable).

The script also shows a live progress overlay on the TV. The shipped
**ElNino** default page already includes it and calls `SelfhostChain.ready()`
automatically when the jailbreak succeeds — the chain fires end-to-end
with no extra setup.

### Manual / testing

Press **Run chain now** in the dashboard (optionally typing a console IP) to
push the chain on demand — handy for re-sending a payload without reloading the
jb page. The console IP is otherwise detected automatically from the request
that signalled ready.

### Chain endpoints (served on the payload host, HTTPS port 443)

| Path | Purpose |
| --- | --- |
| `POST /__chain/ready` | jb → host: loader is up; starts the chain (if `autoSendOnReady`). |
| `GET /__chain/autochain.js` | the drop-in browser script. |
| `GET /__chain/status` | current chain state (JSON). |
| `GET /__chain/events` | live progress (SSE). |
| `GET /__chain/run?ip=` | manual trigger. |

### Wire format note

Default is **raw ELF streamed until the socket closes**, which matches common
PS5 ELF loaders (e.g. ps5-payload-dev `elfldr`). Use the 4-byte length prefix
only if your loader expects one.

## Running without root

Ports 53 and 443 require privileges. Options:

- **Capability (recommended):** `sudo ./scripts/setup-ports.sh` grants
  `cap_net_bind_service` to the Node binary. Re-run after a Node upgrade.
- **systemd:** use [`scripts/selfhost-jb.service`](scripts/selfhost-jb.service),
  which sets `AmbientCapabilities=CAP_NET_BIND_SERVICE`.
- **Custom ports / testing:** set env vars to use unprivileged ports:
  ```bash
  SHJB_DNS_PORT=5353 SHJB_WEB_PORT=8443 SHJB_ADMIN_PORT=8053 npm start
  ```
  (The console can only be pointed at DNS port 53, so custom ports are for
  local testing. `SHJB_TARGET_IP` and `SHJB_HOST` are also honoured.)

## Freeing udp/53

Most Linux machines already run a resolver on port 53, so the DNS server fails
to start with **`EADDRINUSE`**. The usual holders are **systemd-resolved** (it
binds `127.0.0.53:53`) and **dnsmasq**. Two ways to resolve it:

**Bind this server to your LAN IP (no system changes).** systemd-resolved only
listens on `127.0.0.53`, so binding selfhost-jb to your actual LAN IP lets them
coexist — and the console points at that LAN IP anyway:

```bash
SHJB_HOST=192.168.x.y npm start      # your server's real LAN IP
```

(Or set `dns.host` to the LAN IP in `config/runtime.json`. Note `SHJB_HOST`
also binds the web + admin servers to that IP.)

**Or free the port by stopping the other resolver:**

- **systemd-resolved** — turn off its stub listener, then repoint `resolv.conf`
  so the host still resolves:
  ```bash
  sudo sed -i 's/^#\?DNSStubListener=.*/DNSStubListener=no/' /etc/systemd/resolved.conf
  sudo systemctl restart systemd-resolved
  sudo ln -sf /run/systemd/resolve/resolv.conf /etc/resolv.conf
  ```
- **dnsmasq** — either stop it (`sudo systemctl stop dnsmasq`), or keep it and
  set `dns.enabled: false` here, letting dnsmasq do the override/blocking
  (`address=/manuals.playstation.net/<lan-ip>`, and no-IP `address=/…/` lines
  for the block list).

## Configuration reference (`config/default.json`)

| Key | Meaning |
| --- | --- |
| `dns.mode` | `selective` (override listed hosts, forward the rest) or `catchall` (resolve everything to this server). |
| `dns.overrideHosts` | Hosts to redirect to this server. Exact or `*.`-prefixed. |
| `dns.upstream` | Upstream resolvers for forwarded queries (tried in order). |
| `dns.ttl` | TTL (seconds) returned on override answers. |
| `dns.targetIp` | IP that overridden hosts resolve to. Defaults to the detected LAN IP. |
| `payload.root` / `payload.active` | Payload directory and the active subfolder. |
| `chain.steps` | Ordered post-jb steps (`elf` / `delay` / `wait-port` / `redirect`), each with optional `waitBeforeMs` / `waitAfterMs`, and `waitForPort` on `elf`. |
| `chain.elfPort` | Console ELF loader port (default `9021`). |
| `chain.interPayloadDelayMs` | Default gap between ELF sends. |
| `chain.autoSendOnReady` | Start the chain automatically when the jb signals ready. |
| `chain.lengthPrefixBytes` | `0` = raw stream, `4` = send a 32-bit size header first. |
| `chain.consoleIp` | Force a console IP instead of auto-detecting it. |
| `*.port` / `*.host` | Listen ports/addresses for DNS, payload and admin servers. |

## How it works

- `src/dns/` — a UDP DNS server. It parses only the first question to decide
  override vs forward, builds an A answer (or AAAA NODATA, so clients fall back
  to IPv4) for overridden names, and relays everything else to an upstream
  resolver verbatim.
- `src/web/payloadServer.js` — the static host the console reaches, plus the
  `/__chain/*` control plane.
- `src/chain/` — the post-jb chain: `elfSender.js` (TCP push to the ELF
  loader), `orchestrator.js` (runs the ordered steps), `clientScript.js` (the
  drop-in browser script).
- `src/web/adminServer.js` + `public/` — the dashboard and its JSON API
  (`/api/state`, `/api/config`, `/api/restart`, `/api/logs/stream`,
  `/api/chain/*`).

## Scope & responsible use

This project is for running software on **hardware you own**, within your own
network. The included ElNino jailbreak chain is public, open-source software
([GitHub](https://github.com/BreadJS/elnino)). You are responsible for how you
use it, and for complying with the terms and laws that apply to you.

## License

MIT.
