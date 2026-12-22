# Payloads

Each subdirectory here is a selectable payload. The folder chosen as
`payload.active` (set it in the admin dashboard) is served at the web root to
any device that reaches this server through a DNS override.

```
payloads/
  default/          <- shipped benign "override active" page
    index.html
  my-payload/       <- drop your own here
    index.html
    main.js
    ...
```

## Adding your own

1. Create a new folder, e.g. `payloads/my-payload/`.
2. Put an `index.html` (and any `.js`, `.wasm`, assets) inside it.
3. Open the admin dashboard (`http://<server-ip>:8080`), pick it under
   **Active payload**, and save.

Requests are served with `Cache-Control: no-store` and
`Access-Control-Allow-Origin: *`, and unknown paths fall back to the payload's
`index.html` (SPA-friendly). Binary files (`.wasm`, `.bin`, images) are served
with correct MIME types.

## Scope & responsibility

This directory holds **your** content. The project ships only the benign
`default/` page; it does not include or download any exploit. Use this only to
host content you are authorised to run, on hardware you own.
