# selfhost-jb

Self-hosted **DNS + web host** for serving a **private PS5 "User's Guide"
WebKit override** on your own LAN, plus **bulletproof DNS blocking** for
PlayStation and **Nintendo Switch 1 / Switch 2** consoles.

The PS5's **User's Guide** (Settings → *User's Guide, Health & Safety, and
Other Information*) opens a WebKit browser that loads a page from a remote
host. This tool lets you run your **own** DNS resolver and web server so that,
when the console looks up that host, it reaches a page **you** serve on your
local network instead — entirely self-hosted, with no third-party server in
the loop.

For **Nintendo Switch 1 and Switch 2**, the same DNS server cuts the console
off from **every Nintendo service** — system updates, eShop, accounts,
eLicenses, NPLN/NEX online play, BCAT news, telemetry, parental controls,
system transfer, NSO, regional sites and Nintendo's AWS upload buckets — so it
can never pull a firmware update, check in, or let Nintendo block applications.
The default block list ships with both PlayStation and Nintendo presets, and
you can switch between them (or combine them) from the dashboard.

Out of the box it ships the
[**ElNino**](https://github.com/BreadJS/elnino) PS5 jailbreak chain
(by **BreadJS**, **Ascend** & **GK1899**) as the default payload — specifically
[**eymenhuda's fork**](https://github.com/eymenhuda/elnino) (speed & UI tweaks),
supporting firmwares **14.00 – 14.42** via the FontRanges WebKit exploit. After
the jailbreak succeeds, the page hands off to the **PS5 Payload Manager**
([itsPLK](https://github.com/itsPLK/ps5-payload-manager)), served by this same
app, which then loads whatever payloads you want. A scheduled GitHub Action
keeps both the fork and the Payload Manager current with upstream.

```
┌─────────┐   DNS: what is manuals.playstation.net?   ┌──────────────────┐
│  PS5    │ ────────────────────────────────────────▶ │  selfhost-jb     │
│ (WebKit)│ ◀──────────  it's 192.168.x.y  ────────── │ DNS(udp+tcp/53)  │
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
  [Blocking PlayStation & Nintendo servers](#blocking-playstation--nintendo-servers).
- **Nintendo Switch 1 + Switch 2 block list** — cuts the console off from
  **every** Nintendo service by blocking all Nintendo apex domains and
  wildcard regional domains (`nintendo.*`, `nintendoswitch.*`,
  `nintendowifi.net`, etc.), plus Nintendo's telemetry/upload AWS buckets and
  the main public DoH resolvers. The dashboard ships selectable **presets**
  (PlayStation, Nintendo Switch 1 + 2, or Both); the default enables Both.
- **Bulletproof blocking** — blocked names are answered with `NXDOMAIN` for
  **every query type** (A, AAAA, HTTPS, SVCB, TXT, ANY, CNAME, …), on **both
  UDP and TCP** port 53, in **every mode** (including `catchall`), and are
  **never forwarded upstream**. Upstream answers are also inspected so a
  non-blocked name that CNAMEs/DNAMEs or advertises an HTTPS/SVCB target under
  a blocked domain is turned into `NXDOMAIN` as a safety net. Malformed packets
  and dead upstreams cannot crash the server, and blocked-name handling is
  fail-closed.
- **Static payload host** — serves the selected folder from `payloads/` with
  correct MIME types (`.wasm`, `.bin`, images…), `no-store` caching, permissive
  CORS, and SPA-style `index.html` fallback.
- **Payload Manager handoff** — after the jailbreak succeeds, the page hands off
  to the **PS5 Payload Manager** ELF, served by this app over HTTPS at
  `/pldmgr.elf`, so you can load any further payloads from Payload Manager's own
  UI. Nothing is fetched from the internet. See
  [Payload Manager handoff](#payload-manager-handoff).
- **Self-updating** — `npm run sync` (and a scheduled GitHub Action) refresh the
  bundled ElNino fork and Payload Manager from their upstreams, re-applying the
  self-hosting tweaks automatically. See [Staying up to date](#staying-up-to-date).
- **Web control panel** — pick the overridden hosts, the resolved IP and the
  active payload; see the exact DNS address to enter on the console; and watch a
  **live request log** (every DNS hit and HTTP request, with User-Agent) to
  confirm the console connected.
- **Zero dependencies** — pure Node.js (≥18). No `npm install` needed.

## Requirements

- A machine on the **same LAN** as the console (a mini-PC, NAS, Raspberry Pi,
  your laptop…).
- **Node.js 18+**.
- The machine must accept inbound **udp/53**, **tcp/53** (TCP DNS) and **tcp/443**
  (HTTPS payload host) (open the firewall).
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

**PlayStation 5**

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

**Nintendo Switch 1 / Switch 2**

1. **System Settings → Internet → Internet Settings** → select your network →
   **Change Settings**.
2. **DNS Settings → Manual**.
3. Set **Primary DNS** and **Secondary DNS** to the **same server IP** from the
   banner / dashboard. Never leave a public secondary (the console would fall
   back to it and bypass the block).
4. Save and connect. The connection test will fail and Nintendo cannot be
   reached — that is expected and confirms the block is active.
5. **Switch 2:** disable **IPv6** in Internet Settings (or set the IPv6 DNS to
   `::`) so it cannot bypass the IPv4 DNS. Set the same DNS on every saved
   network the console uses.
6. Keep the console's system time/date set, and never point it at a normal DNS
   again. If the console ever boots with a different network profile, the
   block is no longer in effect — see
   [Blocking PlayStation & Nintendo servers](#blocking-playstation--nintendo-servers).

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
holds the shipped defaults. `runtime.json` is watched and applied live when
edited (DNS `targetIp`, `blockHosts`, `overrideHosts`, `mode`, etc. — no restart
needed), and a malformed `runtime.json` is logged and shown in the dashboard
instead of being silently ignored. `SHJB_*` environment variables override
`runtime.json`; the startup log and dashboard show which overrides are active
and the exact `runtime.json` path being read.

## Blocking PlayStation & Nintendo servers

Any host in the **block list** is answered with `NXDOMAIN` ("no such domain")
for **every query type** instead of being forwarded upstream, so the console
simply can't reach it. Edit the list in the dashboard (**Blocked hosts**, one
host per line) or in `config/default.json` under `dns.blockHosts`.

Pattern rules (case-insensitive, trailing dot ignored):

- `example.com` blocks `example.com` and every `*.example.com` subdomain.
- `*.example.com` is accepted as the same thing.
- A `*` **label** matches one or more labels, so `nintendo.*` covers
  `nintendo.com`, `nintendo.co.jp`, `nintendo.com.br`, `nintendo.de`, and every
  other current/future regional Nintendo domain — while `nintendoswitch.*`
  covers `nintendoswitch.com`, `.com.cn`, `.cn`, etc.

The dashboard has one-click **presets** (PlayStation, Nintendo Switch 1 + 2,
Both) that fill the textarea; click **Save & apply** afterwards.
`config/default.json` ships with **Both** enabled.

Blocking precedence is **`overrideHosts` → `blockHosts` → `catchall` →
upstream**. In other words, an explicitly overridden host (like the PS5 User's
Guide) still resolves to this server, but blocked names are blocked in
**catchall** mode too.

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

> Precedence: `overrideHosts` wins over `blockHosts` if a name is in both.
> Blocking still applies in **catchall** mode (blocked names return `NXDOMAIN`
> instead of resolving to this server).

### Blocking Nintendo (Switch 1 & Switch 2)

The **Nintendo Switch 1 + Switch 2** preset cuts the console off from every
Nintendo service. It blocks (each entry covers all subdomains):

- **All Nintendo apex domains:** `nintendo.com`, `nintendo.net`, `nintendo.jp`,
  `nintendo.co.jp`, `nintendo.co.uk`, `nintendo-europe.com`, `nintendowifi.net`,
  `nintendoswitch.com`, `nintendoswitch.com.cn`, `nintendoswitch.cn`,
  `nintendods.cz`, plus the wildcards `nintendo.*` and `nintendoswitch.*` which
  cover every current and future regional ccTLD/domain.
- **Switch 1 system services:** updates (`sun`/`atumn`/`aqua.hac.lp1.d4c`),
  eShop (`e0`–`e3.nintendo.net`, `bugyo.hac...eshop`), accounts
  (`accounts.nintendo.com`), eLicenses (`dragons.hac...`), NPLN/NEX online play,
  BCAT news, telemetry (`receive-lp1.dg/er`), parental controls, system transfer,
  NSO (`lp1.nso.nintendo.net`), friends, and the legacy
  `conntest.nintendowifi.net` / `ctest.cdn.nintendo.net` connection tests.
- **Switch 2 system services:** the `*.p01.lp1.*.srv.nintendo.net` estate —
  connection tests (`ctest.p01...`), updates (`sun`/`atumn`/`aqua.p01.lp1.d4c`),
  eShop (`pushmo`/`tagaya`/`beach`/`pearljam`/`savanna...eshop`), device/app auth
  (`dauth`/`aauth...ndas`), accounts (`c-lp1.accounts.nintendo.com`), eLicenses
  (`dragons`/`dragonst`/`tigers.p01...dragons`), NPLN/NEX, BCAT, telemetry
  (`receive.p01.lp1.dg/er`), Game Chat (`idobata`), album upload (`nega`),
  online save (`scsi`), NSO, parental controls, virtual game cards, etc.
- **Third-party Nintendo buckets:** `nega-lp1-upload.s3.us-east-1.amazonaws.com`
  and `scsi-upload-lp1.s3.us-west-2.amazonaws.com` (Nintendo's AWS telemetry and
  save upload buckets).
- **Public DoH resolvers:** `dns.google`, `cloudflare-dns.com`,
  `dns.quad9.net`. Switch 1/2 have no native DoH, but this stops applets or
  webviews from trying to bypass this resolver. Add/remove them in the block
  list if you need those resolvers on other devices.

What to expect:

- The Switch **connection test fails** and eShop/online play do not work — that
  is intentional. The console cannot download system updates, contact Nintendo
  accounts/eShop, or send telemetry.
- Set **both** Primary and Secondary DNS on the console to this server IP (or
  leave secondary blank/`0.0.0.0`), and on **Switch 2 disable IPv6** (or set the
  IPv6 DNS to `::`) so it cannot bypass the IPv4 DNS. Set it on every saved
  network.
- **Honest limits of DNS blocking:** a DNS server can only block lookups that
  the console sends to it. It cannot stop a hardcoded IP address, a secondary
  DNS server left configured on the console, an IPv6 DNS server from router
  advertisements, or an app that ignores system DNS. For a truly air-gapped
  console, also block the console's outbound WAN traffic (or all traffic except
  your LAN) at the router/firewall — the DNS block list is the first and
  strongest layer, and this server never forwards a blocked name.
- If you suspect a new Nintendo host is missed, watch the **Live requests**
  panel while the console boots and opens eShop/online; add the apex or host
  under **Blocked hosts** and Save & apply. Because `nintendo.net`,
  `nintendo.com`, and the wildcard `nintendo.*` are blocked, new subdomains
  under those domains are already covered.

### Bulletproof DNS behavior

To make sure the block list cannot be side-stepped or fail open:

- **Blocked names are blocked for every query type** — A, AAAA, HTTPS (65),
  SVCB (64), TXT, ANY, CNAME, and anything else — with `NXDOMAIN`, and are
  **never sent upstream**. (Blocking only A/AAAA while forwarding HTTPS/SVCB was
  a bypass; it is closed.)
- **UDP + TCP on port 53.** Both transports are served, and TCP DNS queries are
  answered in order. Firewall must allow `udp/53` and `tcp/53`.
- **Every mode.** `blockHosts` is enforced in `catchall` mode too; only an
  explicit `overrideHosts` match wins over the block list.
- **Upstream answer filtering.** On forwarded queries, the response is parsed
  and every record owner and embedded domain target (CNAME, DNAME, NS, PTR, MX,
  SRV, SOA, HTTPS/SVCB target) is checked against the block list. If a non-
  blocked host aliases to a blocked host, the client gets `NXDOMAIN` instead.
- **Fail-closed.** If a block response cannot be built, the server returns
  `SERVFAIL` — it never forwards a blocked name as a fallback. Invalid config
  entries are ignored safely, malformed query packets get `FORMERR` or are
  dropped (never forwarded), and handler errors are caught so one bad packet
  cannot crash the resolver.
- **Upstream robustness.** DNS replies are accepted only if they match the
  transaction ID and are actual responses; truncated UDP replies retry over
  TCP; dead/timing-out upstreams fail over in order and finally return
  `SERVFAIL`. A blocked query is answered locally even if all upstreams are
  down.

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
- [90DNS](https://gitlab.com/a/90dns) — community Nintendo DNS blocker; source
  of the covered Nintendo domain list and Switch 2 connection-test hostnames.
- [Pretendo Nintendo network wiki — servers](https://nintendo-wiki.pretendo.network/docs/servers)
  — exhaustive Switch 1 / Switch 2 / Wii U / 3DS Nintendo host names and
  purposes (account, eShop, updates, NPLN, telemetry, etc.).
- [`nh-server/switch-guide` — Blocking Nintendo servers](https://github.com/nh-server/switch-guide/blob/master/docs/extras/blocking_nintendo.md)
  — Switch blocking guide and hosts list.

[ps5block]: https://github.com/dyadf/luci-app-ps5block
[idlesauce]: https://github.com/idlesauce/PS5-Exploit-Host
[elnino]: https://github.com/BreadJS/elnino
[alazif]: https://gist.github.com/Al-Azif/6982e30a9653f48c88d0f5a6a8778d05

## Payloads

Drop your content in a folder under `payloads/` and select it in the
dashboard. See [`payloads/README.md`](payloads/README.md). The project ships
the **ElNino** jailbreak page (the [eymenhuda fork][elnino-fork]) in
`payloads/default/`, together with the **PS5 Payload Manager** ELF it hands off
to, served at `payloads/default/pldmgr.elf`. Both are refreshed from upstream by
[`npm run sync`](#staying-up-to-date).

[elnino-fork]: https://github.com/eymenhuda/elnino

## Payload Manager handoff

A PS5 host needs **two stages**: the browser page runs the WebKit + kernel
exploit (the "jb"), then — once the console's **ELF loader** (`elfldr`,
`tcp/9021`) is up — an ELF is loaded into it. ElNino does stage 1 and brings up
`elfldr`; this app hands stage 2 to the **PS5 Payload Manager**.

```
 ┌── stage 1 (ElNino page) ─┐     ┌── stage 2 (Payload Manager) ─────────────┐
 │ WebKit + kernel exploit  │ ──▶ │ page navigates elfldr (127.0.0.1:9021)   │
 │ elfldr comes up on 9021  │     │ to /pldmgr.elf → Payload Manager opens   │
 └──────────────────────────┘     └──────────────────────────────────────────┘
```

When the jailbreak succeeds, the page navigates `elfldr`'s `?uri=` endpoint at
`http://127.0.0.1:9021/?uri=<url>`, pointing it at the Payload Manager ELF this
app serves at **`/pldmgr.elf`** — the page's own HTTPS origin (the
`manuals.playstation.net` override). `elfldr` downloads and spawns it, Payload
Manager comes up on the TV, and from there you load whatever payloads you want
from a PC or USB. Every file — the ELF included — comes from this host; nothing
is fetched from the internet.

**URL switches** (append to the User's Guide URL, or when testing in a browser):

| Parameter | Effect |
| :--- | :--- |
| `?nopld=1` | Stop after the jailbreak; stay on the result page. |
| `?plddelay=<ms>` | Wait this long before the handoff (default 500 ms, 0–60000). |
| `?pld=<url>` | Load a different ELF instead of `/pldmgr.elf`. |

(The ElNino fork's own timing switches — `?timing=0`, `?wait=`, `?spin=`,
`?gpuwait=` — still apply; see the [fork README][elnino-fork].)

## Staying up to date

The served page and the Payload Manager ELF are vendored from upstream and kept
current automatically:

```bash
npm run sync        # = node tools/sync-upstream.mjs
```

This:

1. Clones the [ElNino fork][elnino-fork] (default branch) and copies its page
   into `payloads/default/` verbatim (line endings normalised to LF).
2. Re-applies this project's two tweaks: the page loads only from this host (no
   GitHub fallback), and after the jb it hands off to `/pldmgr.elf` on this
   origin (instead of the fork's GitHub-hosted Payload Manager URL).
3. Downloads the latest **Payload Manager** release from
   [itsPLK/ps5-payload-manager][pldmgr] to `payloads/default/pldmgr.elf` and
   records the version in `payloads/default/pldmgr.version`.

If an upstream changes one of the two regions the script patches, the sync
**fails loudly** instead of shipping a broken page — update the anchors in
`tools/sync-upstream.mjs`.

A scheduled GitHub Action (`.github/workflows/update-upstream.yml`) runs this
daily and, when anything changed, opens a pull request for review rather than
pushing to the default branch.

[pldmgr]: https://github.com/itsPLK/ps5-payload-manager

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
binds `127.0.0.53:53`) and **dnsmasq**. If `dns.host` is the wildcard
`0.0.0.0`/`::` and the port is busy, the server **automatically retries on
`dns.targetIp`** (or the detected LAN IP) — the address the console uses
anyway — so it can coexist with the other resolver without any config change.
Two ways to resolve it explicitly:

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
| `dns.mode` | `selective` (override listed hosts, forward the rest) or `catchall` (resolve everything else to this server). Blocked hosts are blocked in both modes. |
| `dns.overrideHosts` | Hosts to redirect to this server (matches apex + subdomains; `*.` accepted). Overrides win over `blockHosts`. |
| `dns.blockHosts` | Hosts answered with `NXDOMAIN` for every query type (apex + subdomains; `*` label wildcard allowed, e.g. `nintendo.*`). Dashboard presets: PlayStation, Nintendo Switch 1 + 2, Both. |
| `dns.upstream` | Upstream resolvers for forwarded queries (tried in order). |
| `dns.ttl` | TTL (seconds) returned on override answers. |
| `dns.targetIp` | IP that overridden hosts resolve to. Shipped default: `0.0.0.0` — set it to this server's LAN IP (e.g. `192.168.x.y`) in the dashboard; local overrides can also go in `config/runtime.json`. |
| `payload.root` / `payload.active` | Payload directory and the active subfolder. |
| `payload.tls.*` | Self-signed cert paths and `autoGenerate` for the HTTPS payload host. |
| `*.port` / `*.host` | Listen ports/addresses for DNS (UDP + TCP on the same port), payload (HTTPS) and admin servers. |

## How it works

- `src/dns/` — a forwarding DNS server on **UDP + TCP** port 53. It parses the
  first question and applies `overrideHosts` → `blockHosts` → `catchall` →
  upstream. Overrides get an A answer (other types get NODATA so clients fall
  back to IPv4); blocked names get `NXDOMAIN` for every type and are never
  forwarded; catchall resolves everything else to this server. Forwarded
  upstream replies are validated and scanned for blocked references
  (`packet.js`), with TCP fallback for truncated answers. `hostMatcher.js`
  handles suffix/wildcard matching; `blocklists.js` holds the PlayStation and
  Nintendo presets. Tests live in `test/dns.test.js` (`npm test`).
- `src/web/payloadServer.js` — the static HTTPS host the console reaches; it
  also serves the Payload Manager ELF at `/pldmgr.elf`.
- `tools/sync-upstream.mjs` — vendors the ElNino fork + Payload Manager from
  upstream and re-applies the self-hosting tweaks (run by `npm run sync` and the
  update workflow).
- `src/web/adminServer.js` + `public/` — the dashboard and its JSON API
  (`/api/state` including block presets, `/api/config`, `/api/restart`,
  `/api/logs/stream`).

## Scope & responsible use

This project is for running software on **hardware you own**, within your own
network. The included ElNino jailbreak chain is public, open-source software
([GitHub](https://github.com/BreadJS/elnino)). You are responsible for how you
use it, and for complying with the terms and laws that apply to you.

## License

MIT.
