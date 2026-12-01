# Quickstart

Run SpecHunter against the demo shop, break the shop, and open the bugfix spec it writes in Kiro.

You need Node.js 22.13 or later.

## 1. Install and build

```sh
npm install
npm run build:site
```

`npm run build:site` builds SpecHunter and the site. Without it the site pages answer 503.

## 2. Start the demo

```sh
export SHOP_ADMIN_TOKEN="$(openssl rand -hex 32)"
export SPECHUNTER_API_TOKEN="$(openssl rand -hex 32)"
SPECHUNTER_PUBLIC_DEMO=1 npm run demo
```

This starts three processes: the hunt server on `http://127.0.0.1:4318`, the demo shop on `http://127.0.0.1:3000`, and
a traffic generator that sends simulated shoppers to the shop.

Open the site at `http://127.0.0.1:4318/`. The Lab page (`/lab`) shows each check of the shop's spec.

`SPECHUNTER_PUBLIC_DEMO=1` puts the fault switches on the site. Without it the site has no switches.
`SPECHUNTER_API_TOKEN` turns on the Hunt API, which the bugfix command reads. Ctrl-C stops all three processes.

Give the checks about a minute before you break anything. The demo evaluates with a 10 s settle delay and a 10 s
lookback, and the error-rate check needs a full 30 s window of payment calls.

## 3. Break the shop

Turn on `payment-failure` with its switch on The Lab or the For judges page (`/judges`). A switch turned on from the
site turns itself off after 120 s.

You can also call the shop's admin endpoint. A fault set this way stays on until you turn it off:

```sh
curl -X PUT -H "Authorization: Bearer $SHOP_ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"enabled": true}' http://127.0.0.1:3000/admin/faults/payment-failure
```

Criterion 6.2 of the demo-shop spec then turns violated. In the recorded runs of the end-to-end tests
(`npm run test:e2e:demo` and `npm run test:e2e:bugfix`), the violation opened 12.0 to 18.1 s after `payment-failure`
went on. The same runs measured 13.0 to 17.0 s for `slow-db` and 41.1 to 45.1 s for `skip-email`. These figures are
recorded in the note under Requirement 12 of `.kiro/specs/interface/requirements.md`.

## 4. Write the bugfix spec

Find the violation's id on The Lab, then run:

```sh
npm run bugfix -- <id>
```

It prints the folder it wrote, such as `var/bugfix-specs/.kiro/specs/fix-demo-shop-6-2-violation-2/`. Open
`var/bugfix-specs` in Kiro as a workspace. The spec shows under Specs as a bugfix spec.

The Autopsy page of a violation (`/autopsy/<id>`) offers the same spec as a download.
