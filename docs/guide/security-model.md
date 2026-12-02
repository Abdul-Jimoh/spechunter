# Security model

What each part of the hunt server trusts, and what it lets out.

## Hunt API token

`SPECHUNTER_API_TOKEN` guards every `/api/v1/` route. Without it the Hunt API answers 503. A request must send
`Authorization: Bearer <token>`. The server compares SHA-256 digests in constant time. Only `GET` is allowed.

The token never reaches the browser. The site reads only the site views, which need no token.

## Ingest token

`SPECHUNTER_INGEST_TOKEN` guards `POST /v1/traces`. A missing or wrong token gets 401. The comparison is constant
time. When the variable is unset or empty, ingest is open, so run it that way only on a trusted network.

## Evidence guard

Span names and attribute values come from outside, so SpecHunter treats them as untrusted data.

- Only the attributes a check uses are shown, plus `http.route` and `http.response.status_code`.
- Each value is cut to 256 characters, and the cut is marked.
- Every string is written as a JSON literal of printable ASCII, with no backtick, `<`, `>` or `&`. It cannot close a
  code fence in a bugfix spec or open an HTML tag on a page.

The Hunt API, the site views, the MCP tools and the bugfix spec all use the guard.

## Site views

The site views under `/site-api/v1/` are public and need no token. They are off unless `SPECHUNTER_SITE` is `1`.

- They only read. The one write is the site event log of the fault switches.
- They send no token value in any response.
- A trace is served only when it is evidence of the violation named in the path.
- Bugfix downloads are limited to 20 per client address in any 60 s.
- Site pages carry a Content-Security-Policy that allows only the site's own scripts, styles, fonts, images and requests,
  plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`.
- Static files are served only from the built site folder. A path that would step outside it gets 404.

## Fault switches

The fault switches exist only when `SPECHUNTER_PUBLIC_DEMO` is `1`. The hunt server calls the shop with
`SPECHUNTER_SHOP_ADMIN_TOKEN`; the browser never sees it.

| Limit | Value |
| --- | --- |
| Toggles per client address | 6 in any 60 s |
| Toggles from all clients | 60 in any 60 s |
| Client addresses tracked | 10000; the oldest is dropped |
| Request body | exactly `{"enabled": true}` or `{"enabled": false}`, `application/json`, at most 1024 bytes |
| Origin | an `Origin` header other than the site's own gets 403 |
| Shop paths reached | only `/admin/faults` and `/admin/faults/<name>` on `SPECHUNTER_SHOP_URL` |
| Shop timeout | 5 s, then 502 |
| Fault state reads | one shop read answers every client for 1 s |

A request is counted against the limits before its body is checked, so bad requests use up the limit too. An
over-limit request gets 429 with `Retry-After`. `X-Forwarded-For` is ignored unless `SPECHUNTER_TRUST_PROXY` is `1`.

## Fault hold

A fault turned on from the site turns itself off after 120 s. Turning it on again does not extend the time. If the
turn-off fails, the server retries every 10 s. On start-up the server turns every fault off, and on shutdown it tries
once to turn off the faults it turned on.

The 120 s comes from the end-to-end runs (`npm run test:e2e:demo` and `npm run test:e2e:bugfix`): the slowest
violation, `skip-email`, opened 45.1 s after its switch went on. So a visitor sees the violation with time to spare,
and the next visitor finds a healthy shop.

## Polling

The Lab page polls `GET /site-api/v1/lab` every 1500 ms. The server builds one snapshot and shares it for 500 ms, so
many visitors cost about one store read per half second.

## Third-party code in the site

The site's motion uses GSAP with its ScrollTrigger plugin, under GreenSock's Standard "no charge" licence, and Lenis
for smooth scrolling on the Home, For judges and Docs pages, under the MIT licence. Both are bundled into the site's
own scripts at build time, so the Content-Security-Policy still allows only the site's own scripts. When the browser
asks for reduced motion, neither runs any motion and every element shows in its final state.
