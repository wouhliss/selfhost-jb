# ELF payloads (post-jb chain)

Drop the `.elf` (or `.bin`) payloads you want pushed to the console **after the
jailbreak** here, then arrange them in the **Payload chain** panel of the admin
dashboard.

```
payloads/elf/
  etahen.elf
  ftp.elf
  ...
```

## How the chain runs

1. The console loads your jailbreak page (the active `payloads/<folder>`).
2. When the jb finishes and the console's **ELF loader** is listening
   (default `tcp/9021`), your jb page signals the host it is ready — either by
   including the drop-in script:

   ```html
   <script src="/__chain/autochain.js" data-ready-after="2500"></script>
   ```

   or by calling `SelfhostChain.ready()` from your own code at the right moment.
3. The host connects to the console and streams each enabled ELF step in order,
   waiting the configured delay between payloads.

The console IP is detected automatically from the request that signalled ready
(override it in the panel if needed). You can also press **Run chain now** in
the dashboard to push the chain manually to a given IP.

## Wire format

Most PS5 ELF loaders read the ELF straight from the socket until the connection
closes — the default here. If your loader expects a 4-byte size prefix, set
**Length prefix → 4-byte size** in the panel (and the endianness in
`config/default.json`).

## Scope

This project ships **no** ELF payloads. These are files **you** provide and are
authorised to run on hardware you own.
