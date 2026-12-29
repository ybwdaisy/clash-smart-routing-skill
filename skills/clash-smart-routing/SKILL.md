---
name: clash-smart-routing
description: Configure traffic-saving routing for Clash Verge/Rev, macOS FlClash and native Clash (com.hako.network), diagnose proxy waste, recover public AI-service connectivity inside the existing automatic group on demand or with an explicitly enabled watchdog, unify macOS terminal/GUI integration through proxy, or export Shadowrocket configs preserving original rules and push settings. Keep subscription sources intact.
---

# Clash Smart Routing

Configure each device through the same maintained overlay, without exporting subscription secrets or asking the user to edit domain lists.

## Agent usage

For personal DIRECT exceptions in Clash Verge/Rev, use `proxy direct list`, `proxy direct add example.com` and `proxy direct remove example.com`. A bare domain includes the apex and all descendants. See [personal direct routing](references/proxy.md#personal-direct). Keep user domains local. Do not add them to the public router, modify subscriptions or use VPN bindings for this purpose. Verify a new connection against the live `smart-routing-lan-domain` DIRECT provider. The private list survives regular and fresh setup. Review legacy script-only exceptions with the user before a fresh reset because those cannot be safely inferred.

Read this entrypoint and the relevant references, then invoke the bundled scripts with the host's filesystem, shell and UI tools. Resolve relative resources from the complete skill directory and use its actual absolute path as `<skill-dir>`. Keep that directory stable after setup because installed services reference these scripts.

Without local execution access, provide commands and review supplied results; do not claim to have configured the device. Check the [recovery reference](references/node-recovery.md#自动检测与恢复macos) for the background worker's process/log conditions. Public connectivity probes do not verify account login or streaming requests in the user's AI service.

For **all-in-one macOS setup, terminal/GUI proxy, App following, or upgrading the CLI**, read [proxy integration](references/proxy.md). The single public command is `proxy`; install via `proxy-cli.cjs setup`, not separate watchdog/monitor installers. Setup includes the explicitly requested automatic recovery and learning; a read-only diagnosis alone does not authorize background installation. Use native events plus 15-second fallback, never an unbounded fast polling loop. Preserve dynamic native ports and terminal-only `proxy off`; GUI environment changes affect newly launched processes.

For **Gas Mask or changing local hosts mappings**, the [hosts bypass section](references/proxy.md#dynamic-hosts-bypass) describes `noProxyHostsFile`. Read active aliases from the configured hosts file and merge them dynamically into `no_proxy`/`NO_PROXY`; preserve manual entries instead of copying a static hostname list. This bypass applies to clients honoring these environment variables, not macOS system-proxy exclusions.

If the user has installed [Multi VPN](references/proxy.md#multi-vpn), use its CLI for company zones and interface discovery. For concurrent Tunnelblick sessions, use the companion’s `vpn add .corp.example --via route --probe 10.21.8.7` with the actual private IP and verify the per-interface outbound. This skill owns persistent domain rules and acknowledges verified bindings. Multi VPN can independently manage an opt-in temporary Ruijie TUN. Neither skill requires an adjacent installation. Verify bindings in `proxy status --json` and actual service requests. For a confirmed disconnect, keep private, reserved and unresolved destinations blocked. Resolved public addresses continue through normal rules. Stale, ambiguous and legacy missing-interface bindings block the whole zone. Retain native single-OpenVPN support for users without the bridge.

For **Chrome failing only with the system proxy off** while Tailscale and Verge TUN are both active, read [TUN DNS coexistence](references/proxy.md#tun-dns). Compare the OS resolver, TUN Fake-IP and explicit proxy paths. Use `proxy tun-dns check` for read-only diagnosis. Only run `proxy tun-dns install` with explicit authorization for a machine-wide privileged service and when local split DNS is permitted. Keep it separate from setup and upgrades. Validate actual Chrome, MagicDNS, a reachable peer and each active company VPN before and after. Use `proxy tun-dns uninstall` to revert this component if validation fails. Keep existing, independently installed services intact.

For **Tailscale and TailRemote on macOS Verge/Rev**, use [automatic MagicDNS routing](references/proxy.md#tailscale). The installed manager detects the current scoped resolver and maintains DIRECT, DNS and terminal exceptions. Check `proxy status`, then `proxy doctor` with the actual HTTPS origin and port. Test a normal browser request as well as the explicit proxy. Keep detected suffixes local. Never add a blanket `ts.net` exception or bind the tailnet to OpenVPN.

For **private domains reached through a VPN in Clash Verge/Rev**, start with `proxy doctor <failing-host-or-HTTP(S)-origin>`. Compare system, Clash and scoped DNS, routes and both service paths. If indicated, use `proxy intranet list/add/remove` to configure [VPN intranet zones](references/proxy.md#vpn-intranet-zones) for private suffixes; with a connected OpenVPN Connect tunnel the manager binds those zones to its current interface. Test an unlisted descendant through the ordinary terminal and browser, and verify the apex separately for children-only zones. Use [VPN intranet sources](references/proxy.md#vpn-intranet-sources) for exact hostname-to-ingress mappings from a hosts inventory or an frpc TOML file. Keep device-specific zones and source paths in private settings. If direct access through a confirmed OpenVPN interface works while the explicit local proxy fails, follow the [browser and terminal bypass procedure](references/proxy.md#openvpn-system-bypass). Verify the actual browser alongside proxy probes, including when Tailscale is active.

For an explicitly requested **clean rebuild that discards legacy proxy settings**, read [fresh setup](references/proxy-fresh.md) and use `proxy-cli.cjs setup --fresh`. This macOS Verge/Rev-only mode snapshots and cleans legacy shell/services and client overrides before rebuilding, preserving subscriptions and unrelated settings. Ordinary setup still preserves old customizations; never turn a diagnosis or ordinary update into a reset.

For **macOS FlClash**, read [native integration and client selection](references/flclash.md) before applying. Its SQLite profile registry, native scripts, preference/controller setup and kernel validation differ from Verge. Do not edit generated runtime YAML as the persistent solution or invoke FlClashCore with Mihomo CLI flags.

For the **native macOS Clash App (`com.hako.network`)**, read [native VPN integration](references/clash-app.md). This is a separate adapter, not a port-based alias for Verge. It requires explicit authorization for its native VPN, authenticated loopback pairing, and importing the generated script through the App UI. Runtime config reload and file-based learning are unavailable; do not open its TCC-protected App Group. Keep native ports unless the user explicitly requests a shared port.

For an explicitly identified public website under a Multi VPN zone, verify its public DNS result and use `proxy intranet public add www.corp.example`. See [exact public hosts](references/proxy.md#public-hosts). Do not exempt every www name, add a broad DIRECT rule, or publish private domains. For a requested Shadowrocket DIRECT exception, export a [private module](references/shadowrocket.md#public-module).

For **Shadowrocket**, read [remote configuration, private export and device verification](references/shadowrocket.md). A reviewed public remote `.conf` is automatically rebuilt by GitHub Actions after skill changes. Existing private settings still require the separate merger or a local extension. The Clash install/controller workflow below does not apply; publication is not proof of phone activation or background updates.

When preserving phone settings or notification optimization, merge the actual exported `.conf`, not a generic template. For the requested traffic-saving update, use `--dns saving --remote on`: this explicitly replaces only three DNS/rollback settings, adds validated domain-only remote classifications, and retains static AI/APNs guards. Do not claim the phone configured its background updates automatically. The exporter detects original APNs PROXY intent and protects it before Apple/CN DIRECT; the Shadowrocket reference explains conflicting policies and independently enabled old modules.

## Policy

Apply these priorities through a separate global script; preserve every original subscription rule and its relative order:

1. Foreign AI services (including OpenAI, Claude, Apple Intelligence) and GitHub follow the user’s existing main proxy selector through a single-reference alias. Do not choose a separate AI node. Recovery preserves main selector -> existing automatic group, updating only that group's runtime fixed node. Recovery is on demand unless the user explicitly enables the local watchdog described below.
2. Intranet domain categories and private IPv4/IPv6 destinations go direct. Private-IP rules deliberately resolve domains, including public-looking names mapped to VPN/private IPs.
3. Maintained service categories cover large downloads such as Baidu/iCloud/Apple developer downloads and updates, plus Sukka's China-specific Apple/Microsoft CDN classifications. These are examples, not the complete supported app list.
4. All maintained China domains and China IP destinations go direct BEFORE subscription rules, including a newly seen video CDN hostname resolving to a China IP.
5. If the optional computer monitor is enabled, its temporary exact endpoint rules follow the classification rules. It only learns HTTPS traffic that reached the subscription fallback; explicit foreign subscription routes are excluded.
6. Run the existing subscription rules for remaining traffic.
7. Keep the original subscription fallback. Never replace it with DIRECT.

Preserving the subscription means leaving its file and original relative rule order intact; it does not mean giving its proxy decisions priority over domestic DIRECT. The goal is preventing expensive domestic downloads/video from consuming proxy quota. The local domestic overlay deliberately outranks subscription rules. AI remains ahead of all DIRECT classification. Judge each destination by domain/IP rather than exempting an entire app or routing by file size.

Read [policy and verification notes](references/policy.md) for diagnosis, DNS limitations or rollback after a subscription update.

## Install on this device

Use the skill directory as `<skill-dir>` in these commands. Install its locked dependencies with `npm --prefix <skill-dir> ci --ignore-scripts --no-audit --no-fund` on first setup and after a lockfile update. Use Node.js 18+ and npm from the host or the agent's bundled runtime.

```sh
node <skill-dir>/scripts/clash-router.cjs discover
node <skill-dir>/scripts/clash-router.cjs plan
node <skill-dir>/scripts/clash-router.cjs apply
node <skill-dir>/scripts/clash-router.cjs verify
```

The helper detects common macOS, Windows and Linux Clash Verge directories, macOS FlClash, and a previously paired native Clash App. Native Clash is identified by its bundle ID and GUI/packet-tunnel executable; a surviving tunnel counts as active even after the GUI exits. On macOS, commands without `--config-dir` identify the single running desktop app by its executable and bundle ID, then match its configuration directory. Ignore old saved selections in this mode. Both clients running, neither running, ambiguous metadata or an unconfigured app cause a pause/error; never guess from the shared proxy port or an idle core process. `config active` shows this selection. Explicit `--config-dir` remains available for diagnosis; other platforms retain explicit/saved selection. `--core <mihomo-binary>` resolves an undiscovered Verge kernel.

For live tests with multiple desktop proxy clients installed, confirm the old GUI, user or privileged core and native VPN have stopped before activating the next client. Read [protected client testing](references/client-switch.md) for bounded fallback, pre-staged UI, inherited-port compatibility and process identity checks. A saved CLI binding alone does not prevent two apps from changing macOS proxy settings. A request to keep the current client unchanged permits isolated tests, not a live cutover or manager restart.

When the user requires automatic fallback during a client test, use `proxy-switch-guard.cjs` as described in that reference. Capture a working Verge, preserve existing compatibility listeners, quiesce only this tool's workers, and arm/acknowledge the independent guard before the prepared UI batch. Its one 30-second clock includes startup checks, shutdown, retries and verified fallback; process restart cannot renew it. Do not recreate an ad-hoc guard, wait for UI discovery after losing the old proxy, or read an exited App handle. Only exact captured target processes may be terminated. Keep subscription, port and node strategy unchanged. After any failed return, preserve a verified working connection and stop further live trials; a launch is not evidence of recovery.

`plan` is read-only. For Verge, `apply` downloads roughly a megabyte of maintained rule data through the existing local proxy, validates with the actual Mihomo kernel, privately backs up the previous script/runtime, composes the existing global script, and reloads via the local controller (Unix socket or loopback HTTP). It does not edit subscriptions, node definitions, existing groups, DNS, TUN, ports or system proxy settings. FlClash instead uses its native script registry, offline database backup, private loopback controller and brief restart, as described in its reference. Mode becomes Rule, as required for split routing. Updates are idempotent; do not concatenate multiple main functions manually.

The managed group is a hidden single-reference alias to the main selector identified by the original MATCH rule. It follows future UI changes immediately; it has no independent node list or automatic fallback. If MATCH does not identify the desired selector, set `upstreamGroup` in a local settings JSON and pass `--settings-file <path>`; do not guess or hardcode device-specific group names. Legacy `preferredNode` is discarded. Verification resolves the live chain and refuses DIRECT/REJECT or cycles, without choosing another node. Selecting DIRECT in the main group also affects AI; do not claim this alias prevents that user choice.

For AI connectivity, use `probe.cjs`: OpenAI’s public `https://chatgpt.com/robots.txt` must return HTTP 200, with TLS and total elapsed time reported separately from routing correctness. The alias uses this same URL for manual health checks, with automatic checks disabled (`interval: 0`). A failed check reports the failure; it never switches nodes. Leave the subscription’s own selector and automatic selection settings unchanged.

Preserve existing authorization. An explicit request to configure this device permits the corresponding local changes; do not require another confirmation solely because this skill was loaded. Exporting this skill does not authorize uploading local profiles, controller secrets, runtime candidates or backups to GitHub.

## Verify the outcome

- Run `node <skill-dir>/scripts/probe.cjs` for eleven bounded routing probes, including generic China classification for Douyin/Bilibili/WeChat and a numeric China-IP target; inspect its `passed` and per-service evidence. It uses small public requests and a temporary loopback server, and does not test account login or transfer large files.
- Require successful kernel validation and `verify`; inspect all rule providers having nonzero rule counts.
- Confirm the subscription file hash and original rule order are unchanged for file-backed clients. Native Clash exposes only controller observations: verify original runtime-rule order, record `sourceEvidenceKind: controller-observation`, and never claim a subscription-file hash was checked.
- Generate a few small requests through the local proxy: ChatGPT/Claude, Baidu/iCloud or Apple download metadata, and an intranet/private-IP target. Inspect Mihomo `/connections` or `/rules` to prove the matched policy and chain. A 401/403 alone does not prove the route or a working logged-in session. Do not download large test files or call paid AI APIs.
- Run `verify` again after a subscription refresh/restart when feasible, checking persistence of the global extension. Keep node/region availability separate from the routing guarantee.
- If domestic traffic still uses the proxy, inspect its domain/IP, provider membership and actual matching rule. Check whether an older policy placed domestic DIRECT behind the subscription. Fix the overlay or stale data; do not edit the subscription source or add a one-off app exemption. Existing long-lived connections may need to reconnect to pick up the new policy.

Connection inspection may contain private hosts, process names and IPs. Keep evidence local, show only the summary needed, and never commit real configuration fixtures.

## On-demand traffic audit

Run `node <skill-dir>/scripts/traffic-audit.cjs` for current connections: proxied domestic candidates, largest active proxy downloads and unknown destination IPs. It downloads/caches public domain/CIDR data, redacts node names and detailed host labels, and never closes connections or schedules background work. Missing destination IPs are unknown, not verified foreign. AI/GitHub/APNs proxy exceptions are not mistakes. Active-connection bytes are not the airport bill. Existing REJECT rules after the overlay are counted for overlap review; do not reorder complex original rules automatically.

## On-demand AI connection recovery

The user command is **`proxy`**. Bare `proxy` enables the current terminal; `proxy recover` performs recovery. `proxy status` identifies the active App, native ports and live TUN enabled/disabled/unknown state (including device when available); `proxy auto status` and `proxy monitor status` report managed workers. Verge/Rev's privileged service kernel is supported, including its per-user controller socket and verified listener ownership. Do not infer TUN from another VPN's `utun` interface or change TUN just to repair detection. `proxy config` delegates routing operations. See [integration commands, migration and rollback](references/proxy.md).

The unified manager follows App lifecycle/config events with 15-second fallback, stops old workers before starting new ones, and preserves each client's budgets. Both/no clients pause; API operations recheck ownership. Do not install the old independent follower services alongside it. Lower-level explicit-directory workers remain available for diagnostics and non-macOS service managers.

Recovery regions are optional and **unset by default**. Use `proxy region list`, `proxy region set <code> [code...]` and `proxy region reset`. Apply the user’s local filter to plan, recover and the watchdog only. Without a filter retain all non-Hong-Kong leaves. With a filter skip unknown and ambiguous labels. Never broaden the region list if no candidates pass. Native URLTest can temporarily fall back outside the list. Correct drift only from a pin inside the list, subject to the usual budgets. Setting a region does not authorize a live switch.

Antigravity support is independent and off by default. Only enable `proxy auto agy on` on request. It adds two public transport checks, recognizes the running app or CLI, and checks newly appended local AGY logs for explicit location rejection. Generic HTTP 400 does not trigger a switch. See [recovery options and privacy](references/node-recovery.md#recovery-regions).

When the user asks to repeat latency testing and choose a fast non-Hong-Kong node, read [node recovery](references/node-recovery.md). `node <skill-dir>/scripts/node-recovery.cjs check` checks the current route without selecting a node. By default, explicit `recover` measures non-Hong-Kong leaf nodes from the existing automatic group using its own test URL, then checks up to 12 responsive candidates directly against ChatGPT, Google and GitHub twice before pinning the best verified candidate INSIDE that automatic group. Candidate checks use strict expected statuses and never change the current group. Rank passing candidates by worst service response, then mean response and original latency. A 200ms display threshold is informational; a slow/failing subscription latency URL cannot override passing actual service checks. Only narrow candidates using the user’s region setting. Keep the main selector pointing to the automatic group; if the user selected elsewhere, pause instead of changing the main selector. Verify latency and a source-port-correlated ChatGPT request including both groups and the selected node. Never create a separate AI group or edit subscription rules, group definitions, test URLs or intervals during recovery. Failed verification restores the previous fixed node, or clears the fixed override if the group was previously automatic, then stops. A public probe is not proof of an authenticated session in the user’s AI tool. Do not install background recovery from an on-demand request alone.

Hong Kong filtering applies only to proxy recovery candidates. Preserve the native client's group memberships, node definitions and subscription source. Match Hong Kong labels before ranking; labels do not verify geographic egress. Updating this candidate filter does not authorize measuring or switching the current node.

For an explicit request to detect outages and recover without manual commands, the same [reference](references/node-recovery.md#自动检测与恢复macos) describes the recovery worker; use `proxy auto on|off|status` through the unified manager. This is an offline-capable local worker under the unified LaunchAgent, separate from AI-scheduled jobs. By default, while the desktop app is open, it checks three small unauthenticated HEAD requests every 60 seconds and reads only classified recent operational Codex transport errors. Two consecutive transport failures among the three small public HEAD probes or sustained new Codex network errors permit one call to the verified-candidate recovery flow; auth/quota/server responses alone do not. Persist a 10-minute success/30-minute failure cooldown and three attempts/hour. Automatic recovery excludes the failing current node for that round. Verify both the loaded service and a recent live report; test fault-trigger behavior in isolated fixtures without taking down the user's working connection.

## Computer monitoring and bounded learning

For requests to add continuous detection/correction, read [monitor operation and limits](references/monitor.md). On macOS use `proxy monitor on|off|status` through the unified manager. Disabling the worker clears its temporary leases while retaining base routing. Installation is appropriate when the user requests the continuous capability; a read-only diagnosis alone does not authorize scheduling it.

The monitor checks once per minute, validates two separated unauthenticated HTTPS HEAD requests before granting an exact host + single IP + TCP/443 lease, and protects AI/GitHub/APNs. Only original fallback connections qualify; explicit subscription proxy decisions and potentially matching REJECT predicates are excluded. TUN mode suspends learning and clears leases because probe bypass is unverified. Never describe HEAD success as full application or login verification, or a running process as proof that real traffic was saved. Verify the service report, provider state, subscription hash and bounded routing probes after installation. Phone configuration export does not install a monitor.

## Roll back

```sh
node <skill-dir>/scripts/clash-router.cjs rollback
```

Disable the monitor (`proxy monitor off`) before rolling back the base overlay so it does not repair a deliberately removed extension. The helper restores the last installed script/runtime and retains private backups. If the subscription or managed script has changed since installation, it refuses a stale overwrite; use the saved original global script and the client's normal reload to regenerate against the current subscription. Stop after a failed apply has rolled back; diagnose the concrete error before retrying.
