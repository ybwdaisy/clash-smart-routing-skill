/* Independent routing overlay. No subscription files or original rules are rewritten. */
var SmartRouting = (function () {
  var PREFIX = "smart-routing-";
  var GROUP = "Smart Routing · Proxy";
  var VPN = "Smart Routing · OpenVPN";
  var BASE = "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/";
  var SOURCES = {
    ai: "geosite/category-ai-!cn.mrs",
    "apple-ai": "geosite/apple-intelligence.mrs",
    github: "geosite/github.mrs",
    private: "geosite/private.mrs",
    baidu: "geosite/baidu.mrs",
    icloud: "geosite/icloud.mrs",
    "apple-dev": "geosite/apple-dev.mrs",
    "apple-update": "geosite/apple-update.mrs",
    "cn-domain": "geosite/cn.mrs",
    "cn-ip": "geoip/cn.mrs",
    "download-apple-cn": "https://ruleset.skk.moe/Clash/domainset/apple_cdn.txt",
    "download-microsoft-cn": "https://ruleset.skk.moe/Clash/non_ip/microsoft_cdn.txt"
  };
  var GUARDS = ["chatgpt.com", "openai.com", "oaistatic.com", "oaiusercontent.com", "anthropic.com", "claude.ai", "claude.com"];
  var PRIVATE = ["127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "100.64.0.0/10", "::1/128", "fc00::/7", "fe80::/10"];
  function sourceURL(key) { return /^https:\/\//.test(SOURCES[key]) ? SOURCES[key] : BASE + SOURCES[key]; }
  function managedRule(rule) {
    var fields = String(rule).split(",");
    return fields[0] === "RULE-SET" && fields[1].indexOf(PREFIX) === 0;
  }
  function upstreamTarget(config, settings) {
    var matches = (config.rules || []).filter(function (r) { return /^MATCH\s*,/i.test(r); });
    var target = settings.upstreamGroup || (matches.length === 1 ? matches[0].split(",")[1].trim() : "");
    if (!target || target === GROUP || /^(DIRECT|REJECT|REJECT-DROP|PASS|COMPATIBLE|GLOBAL)$/i.test(target))
      throw new Error("Cannot identify the main proxy selector; specify upstreamGroup, not an independent AI node list");
    var exists = (config["proxy-groups"] || []).some(function (g) { return g.name === target; }) ||
      (config.proxies || []).some(function (p) { return p.name === target && !/^(direct|reject|reject-drop|pass|dns|compatible)$/i.test(p.type); });
    if (!exists) throw new Error("Main proxy selector is missing: " + target);
    return target;
  }
  function bindingName(via, device) { return "Smart Routing · VPN · " + via + (via === "tunnelblick" ? "-" + device : ""); }
  function validTailnet(name) {
    return typeof name === "string" && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ts\.net$/.test(name);
  }
  // TUN auto-detection can pin both DNS and outbound sockets to the default
  // physical interface. Keep these two routes on the same MagicDNS tunnel.
  function tailnetBinding(tailnet) {
    if (!validTailnet(tailnet.zone) || !/^utun[0-9]+$/.test(tailnet.device))
      throw new Error("Invalid MagicDNS binding");
    return {zone: tailnet.zone, via: "tailscale", device: tailnet.device, dns: "100.100.100.100#" + tailnet.device};
  }
  function zonePattern(domain) { return domain.charAt(0) === "." ? domain : "+." + domain; }
  // Connected tunnels allow exact opt-outs. On disconnect, only a fresh,
  // unambiguous offline state may pass resolved public destinations.
  function vpnProviderFor(bindings, index, legacyPublicHosts) {
    var b = bindings[index], zone = b.zone, apex = zone.replace(/^\./, "");
    var conditions = ["DOMAIN-SUFFIX," + apex];
    if (zone !== apex) conditions.push("NOT,((DOMAIN," + apex + "))");
    // Fall through to ordinary routing, including past any broader VPN.
    // Offline/stale guards and a more-specific binding still take precedence.
    if (b.device) bindings.slice(0, index + 1).forEach(function (owner) {
      if (!owner.device) return;
      // An explicit list (even []) supersedes the earlier local settings list.
      var names = owner.publicHosts;
      if (names === undefined && legacyPublicHosts && owner.via !== "tailscale")
        names = legacyPublicHosts;
      if (!names) return;
      if (!Array.isArray(names) || names.length > 128) throw new Error("Invalid VPN public hosts");
      var suffix = "." + owner.zone.replace(/^\./, "");
      names.forEach(function (host) {
        if (typeof host !== "string" || host.length > 253 ||
            !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]+$/.test(host))
          throw new Error("Invalid VPN public hostname");
        if (host.endsWith(suffix) && host.endsWith("." + apex))
          conditions.push("NOT,((DOMAIN," + host + "))");
      });
    });
    // A disconnected child must not be picked up by a broader VPN.
    bindings.slice(0, index).forEach(function (child) {
      var name = child.zone.replace(/^\./, "");
      if (child.device || !child.offline || !(name === apex || name.endsWith("." + apex))) return;
      if (child.zone === name) conditions.push("NOT,((DOMAIN-SUFFIX," + name + "))");
      else conditions.push("NOT,((AND,((DOMAIN-SUFFIX," + name + "),(NOT,((DOMAIN," + name + "))))))");
    });
    if (!b.device && b.offline) {
      var reserved = ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8","169.254.0.0/16",
        "172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.168.0.0/16","198.18.0.0/15",
        "198.51.100.0/24","203.0.113.0/24","224.0.0.0/3","2001:db8::/32","2002::/16"];
      var deny = reserved.map(function (cidr) {
        return (cidr.indexOf(":") < 0 ? "IP-CIDR," : "IP-CIDR6,") + cidr;
      });
      // Unresolved names, ULA, link-local, loopback and other non-global IPv6.
      deny.push("NOT,((OR,((IP-CIDR,0.0.0.0/0),(IP-CIDR6,2000::/3))))");
      conditions.push("OR,((" + deny.join("),(") + "))");
    } else if (conditions.length === (zone === apex ? 1 : 2)) {
      return {type:"inline", behavior:"domain", payload:[zone === apex ? "+." + zone : zone]};
    }
    return {type:"inline", behavior:"classical", payload:["AND,((" + conditions.join("),(") + "))"]};
  }
  function apply(config, settings) {
    settings = settings || {};
    if (!Array.isArray(config.rules)) throw new Error("A rule-based subscription is required");
    var original = config.rules.filter(function (r) { return !managedRule(r); });
    var oldProviders = config["rule-providers"] || {};
    Object.keys(oldProviders).forEach(function (key) {
      if (key.indexOf(PREFIX) !== 0) return;
      var p = oldProviders[key];
      var learned = key === PREFIX + "learned" && p.type === "file" && p.path === "./smart-routing-state/learned.yaml";
      if (!learned && p.type !== "inline" && p.url !== sourceURL(key.slice(PREFIX.length)))
        throw new Error("Reserved rule-provider name collision: " + key);
    });
    var groups = config["proxy-groups"] || [];
    if (groups.some(function (g) { return g.name === GROUP; }) && !oldProviders[PREFIX + "ai"])
      throw new Error("Reserved proxy-group name collision");
    // Keep a single live reference to the user's selector, never a snapshot of its node.
    var upstream = upstreamTarget(config, settings);
    var group = {
      name: GROUP, type: "select", proxies: [upstream], hidden: true,
      url: "https://chatgpt.com/robots.txt", "expected-status": 200,
      interval: 0, "empty-fallback": "REJECT"
    };
    config["proxy-groups"] = groups.filter(function (g) { return g.name !== GROUP; }).concat([group]);
    var providers = {};
    Object.keys(oldProviders).forEach(function (key) { if (key.indexOf(PREFIX) !== 0) providers[key] = oldProviders[key]; });
    Object.keys(SOURCES).forEach(function (key) {
      var format = /\.mrs$/.test(SOURCES[key]) ? "mrs" : "text";
      providers[PREFIX + key] = {
        type: "http", behavior: key === "cn-ip" ? "ipcidr" : key === "download-microsoft-cn" ? "classical" : "domain", format: format,
        path: "./ruleset/smart-routing/" + key + (format === "mrs" ? ".mrs" : ".txt"), url: sourceURL(key),
        interval: 86400, proxy: GROUP
      };
    });
    providers[PREFIX + "ai-guard"] = {type: "inline", behavior: "domain", payload: GUARDS.map(function (d) { return "+." + d; })};
    // Deliberately allow resolution: a public-looking intranet name may resolve to a private IP.
    providers[PREFIX + "lan-ip"] = {type: "inline", behavior: "classical", payload: PRIVATE.map(function (cidr) {
      return (cidr.indexOf(":") >= 0 ? "IP-CIDR6," : "IP-CIDR,") + cidr;
    })};
    var intranet = settings.intranetDomains || [];
    if (!Array.isArray(intranet) || intranet.some(function (d) { return typeof d !== "string" || !/^[a-zA-Z0-9._-]+$/.test(d); }))
      throw new Error("intranetDomains must be domain names without rule syntax");
    var vpnHosts = settings.vpnHosts || {};
    var vpnNames = Object.keys(vpnHosts);
    var zones = settings.vpnZones || {};
    function suffixPattern(domain) { return "+." + domain; }
    var directZones = (zones.domains || []).map(zonePattern);
    // curl cannot express descendants-only in NO_PROXY. Keep the domain intact
    // until Mihomo matches it, then bind just this outbound to OpenVPN.
    var vpnProvider = PREFIX + "openvpn";
    var nodes = config.proxies || [];
    var owned = oldProviders[PREFIX + "ai"] && oldProviders[vpnProvider] && oldProviders[vpnProvider].type === "inline" &&
      (config.rules || []).indexOf("RULE-SET," + vpnProvider + "," + VPN) >= 0;
    if (owned) {
      nodes = nodes.filter(function (p) { return !(p.name === VPN && p.type === "direct"); });
      config.proxies = nodes;
    }
    var originalRules = config.rules;
    var ownedNodes = {};
    originalRules.forEach(function (line) {
      var match = /^RULE-SET,(smart-routing-vpn-[0-9]+),(Smart Routing · VPN · (?:openvpn|ruijie|tailscale|tunnelblick-utun[0-9]+))$/.exec(line);
      if (match && oldProviders[PREFIX + "ai"] && oldProviders[match[1]] && oldProviders[match[1]].type === "inline")
        ownedNodes[match[2]] = true;
    });
    if (Object.keys(ownedNodes).length) {
      nodes = nodes.filter(function (node) { return !(node.type === "direct" && ownedNodes[node.name]); });
      config.proxies = nodes;
    }
    var vpnInterface = settings.vpnInterface;
    if (directZones.length && vpnInterface) {
      if (!/^utun[0-9]+$/.test(vpnInterface)) throw new Error("Invalid OpenVPN interface");
      if (nodes.concat(groups).some(function (p) { return p.name === VPN; }))
        throw new Error("Reserved OpenVPN outbound name collision");
      nodes = nodes.concat([{name: VPN, type: "direct", "interface-name": vpnInterface}]);
      config.proxies = nodes;
      providers[vpnProvider] = {type: "inline", behavior: "domain", payload: directZones};
    }
    var bindings = settings.vpnBindings || [];
    var tailDomains = [];
    if (settings.tailnet) {
      bindings = bindings.concat([tailnetBinding(settings.tailnet)]);
      tailDomains.push(suffixPattern(settings.tailnet.zone));
    }
    var exclusions = vpnNames.concat(directZones, tailDomains, (zones.dnsOnly || []).map(zonePattern));
    if (exclusions.length) {
      config.dns = config.dns || {};
      if (config.dns["fake-ip-filter-mode"] && config.dns["fake-ip-filter-mode"] !== "blacklist")
        throw new Error("VPN intranet exclusions require a blacklist Fake-IP filter");
      var filters = (config.dns["fake-ip-filter"] || []).slice();
      exclusions.forEach(function (entry) { if (filters.indexOf(entry) < 0) filters.push(entry); });
      config.dns["fake-ip-filter"] = filters;
    }
    var bound = {};
    var vpnRules = bindings.map(function (binding, index) {
      var key = PREFIX + "vpn-" + index;
      var pattern = zonePattern(binding.zone);
      var target = "REJECT";
      if (directZones.indexOf(pattern) < 0 && tailDomains.indexOf(pattern) < 0) throw new Error("Unknown VPN zone");
      providers[key] = vpnProviderFor(bindings, index, settings.vpnPublicHosts);
      if (binding.device) {
        if (!/^utun[0-9]+$/.test(binding.device)) throw new Error("Invalid VPN interface");
        target = bindingName(binding.via, binding.device);
        if (!bound[target]) {
          if (nodes.concat(groups).some(function (p) { return p.name === target; }))
            throw new Error("Reserved VPN outbound name collision");
          bound[target] = binding.device;
          nodes = nodes.concat([{name: target, type: "direct", "interface-name": binding.device}]);
          config.proxies = nodes;
        }
        if (bound[target] !== binding.device) throw new Error("Conflicting VPN interfaces");
        if (binding.dns) {
          var policy = config.dns["nameserver-policy"] || {};
          if (policy[pattern] && policy[pattern] !== binding.dns) throw new Error("Conflicting VPN DNS policy");
          policy[pattern] = binding.dns;
          config.dns["nameserver-policy"] = policy;
        }
      }
      return "RULE-SET," + key + "," + target;
    });
    if (vpnNames.length) {
      if (config.dns["use-hosts"] === false) throw new Error("VPN intranet mappings require use-hosts");
      config.hosts = config.hosts || {};
      vpnNames.forEach(function (name) {
        if (Object.prototype.hasOwnProperty.call(config.hosts, name) && config.hosts[name] !== vpnHosts[name])
          throw new Error("VPN intranet mapping conflicts with an existing Clash host");
        config.hosts[name] = vpnHosts[name];
      });
    }
    providers[PREFIX + "lan-domain"] = {type: "inline", behavior: "domain", payload: ["+.localhost", "+.local", "+.lan", "+.internal"].concat(intranet.map(suffixPattern), vpnNames, settings.vpnBindings ? [] : directZones)};
    if (settings.monitorEnabled) providers[PREFIX + "learned"] = {
      type: "file", behavior: "classical", format: "yaml", path: "./smart-routing-state/learned.yaml"
    };
    config["rule-providers"] = providers;
    function rule(name, target) { return "RULE-SET," + PREFIX + name + "," + target; }
    var priority = [rule("ai-guard", GROUP), rule("ai", GROUP), rule("apple-ai", GROUP), rule("github", GROUP),
      rule("private", "DIRECT"), rule("lan-domain", "DIRECT"), rule("lan-ip", "DIRECT"),
      rule("baidu", "DIRECT"), rule("icloud", "DIRECT"), rule("apple-dev", "DIRECT"), rule("apple-update", "DIRECT"),
      rule("download-apple-cn", "DIRECT"), rule("download-microsoft-cn", "DIRECT")];
    priority = priority.slice(0, 4).concat(vpnRules, priority.slice(4));
    if (providers[vpnProvider]) priority.splice(4, 0, rule("openvpn", VPN));
    // Domestic classification must beat subscription proxy decisions, not just MATCH.
    // Otherwise a broad subscription proxy rule can consume GB of domestic traffic.
    config.rules = priority.concat([rule("cn-domain", "DIRECT"), rule("cn-ip", "DIRECT")],
      settings.monitorEnabled ? [rule("learned", "DIRECT")] : [], original);
    config.mode = "rule";
    return config;
  }
  return {apply: apply, validTailnet: validTailnet, tailnetBinding: tailnetBinding, vpnProviderFor: vpnProviderFor, bindingName: bindingName, vpnOutbound: VPN, zonePattern: zonePattern, upstreamTarget: upstreamTarget, sources: SOURCES, sourceURL: sourceURL, group: GROUP, prefix: PREFIX, managedRule: managedRule, guards: GUARDS, privateRanges: PRIVATE};
})();
