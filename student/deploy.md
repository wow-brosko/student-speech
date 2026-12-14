# Static deployment and rollback

The deployment uses a dedicated HTTPS virtual host and a directory of versioned static files. An active release needs no application worker, database or credentials. Verify the source and license materials before publishing a package.

The [Nginx reference](nginx-reference.conf) contains the standalone and embedded policies in one dedicated host. Use the existing ACME client and confirm its certificate paths before enabling HTTPS. The root redirect include holds one line, for example `return 302 /r/2026-12-12.1/;`. Set `--embed-parent https://ai.abrosko.ru` during packaging only when the separate client integration is approved. The packager includes the served allowlist in its checksums.

## Stage and verify

1. Build on a development or CI host. Check the asset manifest and verify the assembled package with `sha256sum -c SHA256SUMS`. Record the source commit and hashes.
2. Verify DNS, certificate coverage, renewal and host isolation. Check A and AAAA separately when both are published. Record the current entrypoint's redirect target.
3. Upload to a new directory outside the active public tree. Verify hashes on the destination. Move the complete directory into the virtual host at an unused path such as `/r/2026-12-11.1/`. The directory must be on the same filesystem for an atomic move.
4. Serve the release files read-only. Serve JavaScript as `text/javascript`, WebAssembly as `application/wasm`, and precompressed weight files as `application/gzip`. The app inflates model bytes, so leave `Content-Encoding` unset for weight files.
5. Test the versioned URL before changing the entrypoint. Check status and content for the page, scripts, license, source link, WASM and each model file. Run one short transcription with synthetic speech. Verify that only static GET requests leave the browser.

## Activate

- The stable root issues a temporary redirect to the chosen version and uses `Cache-Control: no-store`. Use a tested, narrowly scoped Nginx fragment for this mapping. Versioned paths use immutable caching and remain unchanged.
- The standalone virtual host permits its own scripts, styles, requests and workers. A CSP can use `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, `connect-src 'self'`, `style-src 'self'`, `img-src data:`, `frame-ancestors 'none'`, `base-uri 'none'` and `form-action 'none'` with `default-src 'none'`. Apply the headers to the worker responses as well. Test the actual browser and microphone after delivery.
- Run `nginx -t` before reloading. Check the effective redirect and active resource hashes, then check the other virtual hosts. Record cache headers and deployment times.

## Roll back

Restore the matching entrypoint mapping to the previous verified version, test and reload Nginx, then confirm the redirect and asset hashes. Keep the previous files available to existing tabs. Test embedding separately with an explicit child `frame-ancestors` allowlist, a restricted parent `frame-src`, and browser and message-origin checks.
