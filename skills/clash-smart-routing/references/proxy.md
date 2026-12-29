# macOS 上使用 proxy

日常使用只需记住三个命令。运行 `proxy` 开启当前终端代理，`proxy status` 看当前客户端、端口和 TUN 状态，`proxy doctor <域名>` 排查某个内网服务。手机端请看 [Shadowrocket 指南](shadowrocket.md)。

<a id="pr7-mac"></a>

## 在另一台 Mac 验证内网访问

准备 Git、Node.js 18+ 和 npm。连接这台 Mac 平时使用的公司 VPN，只开一个已经导入订阅的 Clash 客户端。如果问题发生在 TUN 开启时，保持该状态。公司域名后缀自动同步适用于 macOS Clash Verge/Rev。

**1. 取出主分支版本。** 下面使用一个新的试用目录。整段在同一个终端执行。已有这个试用目录时，从 `cd` 那一行开始。这样可保留原来的仓库、终端命令和后台服务。

```sh
git clone https://github.com/ybwdaisy/clash-smart-routing-skill.git "$HOME/clash-smart-routing-check" &&
cd "$HOME/clash-smart-routing-check" &&
git switch main &&
git pull --ff-only origin main &&
npm --prefix skills/clash-smart-routing ci --ignore-scripts --no-audit --no-fund
```

**2. 确认版本并测试实际地址。** 将最后一行的示例换成你平时在浏览器打开的服务来源地址。只写域名会测试 HTTPS 443；HTTP 或非标准端口请带上协议和端口。地址只包含主机和可选端口。

```sh
git rev-parse --short HEAD
cli="$PWD/skills/clash-smart-routing/scripts/proxy-cli.cjs"
node "$cli" help
node "$cli" status
node "$cli" doctor http://git.corp.example.test
```

提交号应与 仓库主分支提交一致，帮助中应出现 `proxy doctor <host or HTTP(S) origin>`。这里直接运行试用目录里的 CLI，即使原来有同名命令也能准确测试新版。以上步骤验证诊断功能和当前网络；它们不会安装后台服务或应用新的域名规则。

**3. 核对结果。** 先看输出中的客户端和目标地址，再看最后两行的访问结果和结论。用浏览器打开同一地址核验业务页面。若要进一步验证域名规则生效，需先按下节安装本版，再按[内网域名设置](#vpn-intranet-zones)配置自己的后缀，重新运行同一条诊断，并在 Clash 连接面板核对该请求命中 `DIRECT`。外网用 `proxy check` 做对照。

<a id="installation-and-update"></a>
<a id="install"></a>

## 安装或更新日常使用的 proxy

已在用的 Mac 可先完成上面的独立诊断，再决定是否升级。普通升级使用 `setup`。只有明确要备份并清理旧 DNS、分流和终端配置时才使用 [全新重建](proxy-fresh.md)。

安装器写入 zsh 入口和一个用户 LaunchAgent。当前版本复制到 `~/.local/bin/proxy` 的启动器默认从 `${CODEX_HOME:-$HOME/.codex}/skills/clash-smart-routing` 加载 CLI。请让这个位置指向本次要使用的完整 Skill，以便终端与后台运行同一版。

- **已有 Skill**：用原来的安装方式更新该目录，或更新它已经指向的仓库。通过 Git 更新时，在对应仓库的 `main` 分支执行 `git pull --ff-only origin main`。
- **首次安装且该目录尚不存在**：在准备长期保留的仓库根目录执行下面这段，将 Skill 链接到启动器的默认位置。目录已存在时先核对其来源。

```sh
skills_root="${CODEX_HOME:-$HOME/.codex}/skills"
mkdir -p "$skills_root"
if [ ! -e "$skills_root/clash-smart-routing" ] && [ ! -L "$skills_root/clash-smart-routing" ]; then
  ln -s "$PWD/skills/clash-smart-routing" "$skills_root/clash-smart-routing"
fi
```

从安装位置预览、应用、验证。保留仓库和 Node.js 路径，以便后台服务后续启动。

```sh
skill_dir="${CODEX_HOME:-$HOME/.codex}/skills/clash-smart-routing"
npm --prefix "$skill_dir" ci --ignore-scripts --no-audit --no-fund
node "$skill_dir/scripts/proxy-cli.cjs" help
node "$skill_dir/scripts/proxy-cli.cjs" setup --dry-run
node "$skill_dir/scripts/proxy-cli.cjs" setup
source ~/.config/zsh/proxy.zsh
proxy help
proxy status
proxy check
proxy check --gui
```

`setup` 会核对分流规则，按需启用客户端系统代理、接入当前用户的终端与新 GUI 进程，迁移本工具原有的后台服务。过程可能重新加载配置或重启客户端。私人备份在 `~/.config/proxy/`；安装失败时独立守护会尝试恢复并验证。GUI 探测依赖系统 Swift 工具；显示跳过时还需实际用 GUI 应用验证。Verge/FlClash 沿用客户端端口和 TUN 设置。原生 Clash 需要先完成 [VPN 授权和控制接口配对](clash-app.md)。

<a id="personal-direct"></a>

## 个人固定直连（macOS Clash Verge / Rev）

仅在网站明确要求直连时添加。国内网站通常已经由域名库和 IP 库覆盖。保持一个已配置的 Verge 客户端运行，使用裸域名，不加协议、端口、路径、前导点或星号。

| 命令 | 效果 |
| --- | --- |
| `proxy direct add example.com` | 主域名和全部子域名直连，重复添加只保存一次 |
| `proxy direct list` | 查看个人清单，已有独立清单时可以离线查看 |
| `proxy direct remove example.com` | 删除这一条后缀，保留单独添加的更具体后缀 |

增删会更新 Clash 规则。若当前启用了自定义路由或托管 TUN，请等普通 TUN 恢复后再编辑。已有连接可能沿用原出口，重新打开网站并在连接面板检查新请求。常见命中为 `smart-routing-lan-domain → DIRECT`。AI、GitHub 和 VPN 专用规则优先。移除个人规则后，网站仍可能被国内规则或订阅判为直连。

默认清单是 `~/.config/clash-smart-routing-personal/direct-domains.json`，独立于客户端、订阅和 Skill 目录。普通安装和全新重建会读取它。换机时可以私下复制这份文件再运行 `proxy setup`。不要把清单提交到公开仓库。该功能不更改系统代理绕过、终端的 `no_proxy` 或手机配置。

## 看懂内网诊断

`proxy doctor` 单独运行会显示状态。带实际域名时，它比较 macOS 系统 DNS、Clash 本地 DNS 监听、Clash 上游 DNS 和匹配的系统分域 DNS，读取返回地址的路由，并对服务发起两次限时 HTTP HEAD 请求。一次绕过显式代理，一次经过当前本地代理。两条路径都遵循 macOS 路由，开启 TUN 时尤其要看目标 IP 的出口网卡。工具不携带登录凭据或跟随重定向。

| 看到什么 | 下一步 |
|---|---|
| 两条路径都有可用响应 | 在实际应用打开同一服务。要确认省流，再看 Clash 面板中这条连接的策略。 |
| 经本地代理可达，绕过显式代理失败 | 保留经 Clash 的路径，检查终端的 `NO_PROXY` 和 macOS 系统代理绕过列表。 |
| 系统有真实地址，Clash DNS 返回 Fake-IP，目标服务同时失败 | 核对该域名是否落在已配置的内网后缀，并检查 Fake-IP 排除是否在运行配置生效。 |
| 分域 DNS 能解析，Clash 返回 `NXDOMAIN` | 检查该后缀的 `nameserver-policy` 是否使用了已验证的公司 DNS。仅排除 Fake-IP 仍需上游能回答查询。 |
| 真实内网 IP 的路由指向当前 Clash TUN | 按本机 VPN 实际下发的路由核对 TUN 排除项。两个接口都叫 `utun` 时用完整设备名区分。 |
| `unavailable`、无响应、证据不足 | 某些客户端没有开放本地 DNS 监听。先核对 VPN、服务协议和端口，再结合其余 DNS 与路由结果判断。 |

需要结构化结果时运行 `proxy doctor http://git.corp.example.test --json`。报告含本机 DNS 和路由信息，分享前可隐去公司域名和 IP。HTTP 响应证明服务在该路径有响应，登录权限仍需在业务应用核验。

<a id="tailscale"></a>

## 自动直连 Tailscale 私有域名

macOS 上的 Clash Verge / Rev 在执行 `proxy setup` 后，由已有后台管理器跟随 Tailscale。新电脑只需安装这版技能、完成常规设置并连接启用了 MagicDNS 的 Tailscale，顺序不限。已有安装升级后也要重跑 `proxy setup`。后台会在应用或配置变化时检查，稳定运行时每 15 秒复查。

- 管理器从 `scutil --dns` 识别唯一的 `<网络名>.ts.net` 分域解析器，要求它使用 Tailscale 的 `100.100.100.100` 且位于独立的 utun 接口。只出现搜索域、只安装了客户端、禁用了 Tailscale DNS 或有多个候选时，均不新增规则。
- 浏览器经 Clash 访问时，管理器将 MagicDNS 查询和该域名的直连出站都绑定到检测出的 Tailscale 网卡，并排除 Fake-IP。网卡编号变化时会重新绑定。可在连接面板查看 `Smart Routing · VPN · tailscale`。新终端及读取代理环境的新应用还会收到对应的 `no_proxy` 和 `NO_PROXY`。已有终端可运行 `proxy on`。无需手填系统代理绕过项。
- 切换或断开后，下次成功同步会清理旧的自动规则。手动添加的系统绕过、个人直连和 `noProxy` 保留。与已有 VPN 域名或内网主机映射重叠时以显式配置为准。管理器不会改写订阅、TUN 网段或其他网络的 DNS。
- 执行 `proxy status` 检查 Tailscale 行。用 `proxy doctor` 加上实际访问地址和端口（TailRemote 通常为 7443），核对直连和代理均有响应，再用浏览器访问另一台设备。若没有识别到网络，检查系统分域 DNS 和 Tailscale 的 DNS 设置。不要将整个 `ts.net` 加入直连清单。

<a id="tun-dns"></a>

### 纯 TUN 与 Tailscale 的 DNS 共存（可选）

适用于 macOS 上同时开启 Clash Verge / Rev TUN 与 Tailscale，显式代理正常、纯 TUN 下部分 HTTPS 连接却中断的情况。Tailscale 的空匹配项可能让公网请求也使用它的解析结果。此时流量虽然进入 TUN，内核拿到的却可能只有错误的目标 IP。先确认组织允许将公网 DNS 交给本机分流。若管理员要求全域 DNS、正在用出口节点接管 DNS 或不确定私有域名依赖，请保留现有设置。

**启用前**　记录 Tailscale 的可达设备和每条公司 VPN 的实际服务。用 `scutil --dns` 查看默认解析器，运行 `dscacheutil -q host -a name chatgpt.com`，比较 `curl -q --noproxy '*' -I https://chatgpt.com/robots.txt` 与 `proxy check`。前者绕开显式代理，后者走本地代理。两者都失败时先排查节点。

```sh
proxy tun-dns check       # 读取服务和接口，编译临时检查器，不写入 DNS
proxy tun-dns install     # 确认需要且允许系统级修改后执行一次
proxy tun-dns status      # active / standby / checking / paused / rolled-back
```

- 仅支持装有 Xcode Command Line Tools 的 macOS、可验证的 Verge 内核、标准 `198.18.0.0/16` Fake-IP、主 IPv4 DNS 经该 TUN 可达，以及独立版 Tailscale 的唯一 MagicDNS 服务。根据系统服务、接口和实际 DNS 回答判定。识别不唯一、已有自定义匹配顺序、缺少私网后缀或没有空匹配项时不安装。预检成功只表示具备条件，不能证明故障原因。
- `install` 使用管理员认证安装本机系统服务 `local.clash-tun-split`，对该 Mac 所有用户生效。程序在 `/Library/PrivilegedHelperTools/local.clash-tun-split/`，启动项在 `/Library/LaunchDaemons/local.clash-tun-split.plist`。探测时降权，仅使用系统工具。启动项记录安装时核验的 HTTP 端口。若更改端口，需卸载并重新安装此组件。
- 每 5 秒检查服务状态。两条隧道同时运行且预检通过时，仅从 Tailscale **当前动态 DNS 配置** 的 `SupplementalMatchDomains` 移除空字符串。保留显式后缀、搜索域、MagicDNS 地址和其他网络服务。公网查询沿主 DNS 路由进入 TUN。不会修改 Tailnet 控制台、订阅、VPN 路由或系统代理开关。
- 每次应用前先在 `/var/db/local.clash-tun-split.plist` 保存本机恢复记录。独立于当前终端的守护检查 Fake-IP 和经纯 TUN、回环代理访问 ChatGPT 公开文件的结果。验证预算 20 秒，失败、超时或验证中崩溃后重新启动时尝试回退，目标是在 30 秒内还原本次 DNS 改动。系统卡死或上游断网时无法保证恢复时长。已生效后不持续请求外网。状态显示上次验证结果，不能代替实时业务测试。
- TUN 或 Tailscale 退出时，只还原仍与本工具所写内容完全一致的配置。服务已断开不重建，外部更改不覆盖。重复被改写时暂停。先检查其他网络管理程序。普通 `proxy setup`、`proxy setup --fresh`、`proxy off` 和 `proxy uninstall` 都不管理这个独立组件。

**验收与撤销**　确认 `proxy tun-dns status` 为 `active`，再用 `proxy tun-dns check` 复测。用禁用显式代理的 Chrome 测试原网站，核对 Clash 的 TUN 连接和域名规则。用 `dscacheutil` 复核私网完整域名与短名，执行 `tailscale ping <已知在线设备>`。逐条检查公司 Git、网卡和官网。公开端点通过不代表已登录，证书过期需单独处理。如有异常，运行 `proxy tun-dns uninstall`，按系统提示认证后核对原解析。独立旧版守护会被识别并保留，需用其原有卸载方式维护。

<a id="openvpn-system-bypass"></a>

### Chrome 上外网正常，内网 Git 经系统代理返回 502

在 Clash Verge/Rev、公司 OpenVPN 同时开启时，先运行 `proxy doctor http://git.corp.example.test`，换成实际服务地址。若系统 DNS 的所有地址都经已连接的 OpenVPN 网卡、直连服务有响应、强制经过本地代理却失败，若公司按域名后缀划分内网，先用下一节的 `proxy intranet add .corp.example.test`，再用原命令和浏览器复测。只有需要单独绕过某个服务时才按以下步骤处理。端口和网卡编号以本机输出为准。

1. **浏览器**　在 Verge 的「设置 → 系统代理」打开绕过设置，先记下全部现有项。启用自定义列表，保留原有项并追加已验证的主机，保存到 Verge。如果公司确认一个域的**所有子域**都应走 VPN，可填 `*.corp.example.test`；根域保留原有策略。用 `scutil --proxy` 核对生效项。仅修改网络服务的临时值，可能在 Verge 下次启动时被覆盖。
2. **终端**　运行 `proxy intranet bypass add http://git.corp.example.test`。命令重新验证两条路径和 OpenVPN 网卡，然后只把输入的主机名写入已有的 `noProxy` 列表。匹配细节取决于程序，例如 curl 也会匹配这个主机名之下的子域。新开终端或运行 `proxy on` 生效。撤销用 `proxy intranet bypass remove git.corp.example.test`；浏览器绕过项在 Verge 里单独撤销。
3. **验收**　用平时的 Chrome 同时打开内网服务、官网、外网站点，并用日常终端命令访问同一服务。`doctor` 的强制代理测试会刻意绕开例外，修复后仍可能返回 502。用 Skill 的 `scripts/probe.cjs` 查看国内站点与中国 IP 的实际 DIRECT 规则命中。

Tailscale 也在运行时，可以同时开启 Verge 系统代理与 TUN。若要验证纯 TUN，在目标浏览器实际访问外网，并用 `proxy doctor` 对比系统 DNS 和访问路径。`proxy check` 经本地代理探测，无法单独证明纯 TUN 的浏览器访问。若名字只有 Clash 能解析，继续保留经 Clash 的路径。

<a id="multi-vpn"></a>

## 多家公司 VPN（macOS Verge/Rev）

只需要代理分流与终端、GUI 同步时，单装本工具即可。只需要解决锐捷与 Clash Verge TUN 的冲突时，单装支持独立模式的 Multi VPN，按其说明开启 `vpn tun on`。两者无需安装在相邻目录。

从已有 `proxy intranet` 迁移时，先更新本 Skill 并加载新版管理器，再安装 [Multi VPN](https://github.com/ybwdaisy/multi-vpn-skill)。连接原 VPN 后，用真实服务替换示例地址，运行 Multi VPN 的 `node scripts/vpn.cjs setup --verify https://portal.corp.example`。已有后缀按 OpenVPN 迁移；旧的 hosts 和 frpc 来源、仅 DNS 后缀同时导入。新公司使用 `vpn add .office.example --via ruijie`，也可用 `--probe git.office.example` 按系统路由判断。

Multi VPN 将绑定写入私有版本化规则文件。Clash 管理器负责验证和热加载。各级子域按更具体的后缀优先匹配，根域是否包含由前导点决定。VPN 明确断开后，解析到公网的子域继续匹配原有分流规则。内网、保留地址或解析失败仍会被拒绝。快照过期、接口不明确或旧版没有提供断开标记时，仍拒绝整个后缀。两个工具都要更新才能使用此功能。检查 `vpn status`、`proxy status --json` 的 bindings 以及实际浏览器和终端请求。macOS 系统代理绕过和手工 NO_PROXY 优先由操作系统处理。

联动时，管理器把已核验的快照指纹写入私有运行状态。绑定、hosts 或仅 DNS 的后缀变化后，Multi VPN 等待新指纹，再按需启用临时 TUN。可用 `vpn tun status` 核对，`bridge` 表示联动，`standalone` 表示独立，`waiting-rules` 表示规则尚未核验。系统代理可用不能证明 TUN 已开启。

快照有效且本机有受管 vpn 命令时，`proxy intranet list/add/remove` 和 `proxy doctor <地址>` 转给 vpn。精确 bypass 和旧版 JSON 诊断继续可用。卸载 Multi VPN 后，旧配置自动接回。未安装 Multi VPN 时沿用以下单 OpenVPN 流程。

<a id="public-hosts"></a>
### 公司后缀中的公网官网

先更新本工具和后台管理器，再更新 Multi VPN 并重载其后台服务。仅在确认该主机应走公网、DNS 能返回公网地址后，指定完整主机名。

```sh
proxy intranet public add www.corp.example
proxy intranet public list
proxy doctor https://www.corp.example
proxy doctor https://git.corp.example
# 如需撤销，运行 proxy intranet public remove www.corp.example
```

命令委托给 `vpn public`，按最具体的公司后缀保存。只有这个主机跳过 VPN，按原国内、代理及订阅规则决定出口。`api.www.corp.example` 仍走公司 VPN。例外不修改 DNS、系统绕过列表或 `NO_PROXY`，无法修复公司 DNS 返回的错误地址。快照过期、隧道不明确或已断开时保留原有保护。旧版本地试用配置中的 `vpnPublicHosts` 在对应后缀首次使用新列表前继续生效，切换时请把该后缀下需要保留的主机全部加入新列表。

<a id="vpn-intranet-zones"></a>

## 内网域名后缀（Verge/Rev）

日常使用直接运行 `proxy intranet`。把示例换成公司的实际后缀：

```sh
proxy intranet add example.com
proxy intranet list
proxy status
proxy doctor http://git.example.com
```

`add` 保存本机设置，已安装的 Verge/Rev 后台会自动同步；无需重新执行 setup。`list` 显示已保存的两类后缀，应用结果见 `proxy status`。撤销单项用 `proxy intranet remove example.com`。若 CNAME 目标只需真实解析，用 `proxy intranet add private-ingress.example.test --dns-only`，移除时同样加 `--dns-only`。命令沿用 `~/.config/proxy/settings.json` 的 `vpnIntranetZones.domains` 和 `dnsOnly` 字段，可与已有设置一起使用。

| 填入的后缀 | 根域 `example.com` | `git.example.com` | `api.dev.example.com` | `otherexample.com` |
|---|---|---|---|---|
| `example.com` | 匹配 | 匹配 | 匹配，更深层也匹配 | 不匹配 |
| `.example.com` | 不匹配 | 匹配 | 匹配，更深层也匹配 | 不匹配 |

如果已有根域规则，先添加前导点规则，再移除旧项（例如 `proxy intranet remove example.com`）。两个条目共存时根域仍匹配。升级 Skill 后先按安装章节手动运行一次 `proxy setup`，让后台管理器载入新版校验。

对纯域名，Skill 会为 Clash 生成 `+.example.com`，将匹配域名排除出 Fake-IP，并在 Clash 内使用 `DIRECT`。这两个 JSON 后缀字段不接受 `*.example.com`。直接编写 Mihomo 域名集合或 Fake-IP 过滤规则时，原生 `*.example.com` 只匹配一层，`.example.com` 匹配各级子域，`+.example.com` 同时包含根域和各级子域。[Mihomo 域名通配符](https://wiki.metacubex.one/handbook/syntax/#域名通配符)

在 macOS 上连接一个 OpenVPN Connect 隧道后，Verge/Rev 后台从系统读取它的实际接口，为直连后缀生成专用直连出站。终端和浏览器经 Clash 访问时，都在内核按域名匹配；浏览器已有系统绕过项时由 macOS 路由。接口号变化或断开后后台会重新同步。没有唯一可识别的 OpenVPN Connect 隧道时沿用原有 DIRECT 路径。

用未单独加过的子域执行 `curl -I https://app.corp.example.test`，再用 Chrome 打开同一地址。`proxy status --json` 中的 `vpnIntranet.vpnInterface` 显示已同步的 OpenVPN 接口。

`--dns-only` 沿用已有连接策略。两类后缀都不会自动扩大 `NO_PROXY`。

保存后，后台在启动、配置变化及每五分钟复核一次本地配置和规则元数据。运行 `proxy status --json` 查看 `vpnIntranet.status`。`configured` 表示已核对配置和运行规则，需要再测具体服务；`runtime-mismatch` 表示发现配置或规则不一致；`sync-failed` 表示同步或核验失败。增删完成后，等待同步并再测同一个实际域名。

<a id="vpn-intranet-sources"></a>

## 已知私网 IP 的精确主机（Verge/Rev）

仅在域名依靠本地映射、且已知正确私网入口时配置 `vpnIntranetSources`。将字段并入同一个设置文件，例如：

```json
{
  "vpnIntranetSources": [
    {"type": "hosts", "path": "/absolute/path/to/vpn-hosts"}
  ]
}
```

专用清单每行填写私网 IP 和完整主机名，例如 `10.20.30.40 dashboard.example.test`。frpc 的私网 `serverAddr` 同时承载 HTTP/HTTPS 虚拟主机时，可选 `frpc-toml` 并填写 TOML 的绝对路径。导入器按 `start` 和 `enabled` 选择 `customDomains`；入口地址不同、有通配域名、includes 或模板时，使用精确主机清单。文件保存在本机。

后台为映射添加 Clash hosts、Fake-IP 排除及直连规则。只有 `/etc/hosts` 中该名称的记录全部指向预期地址时才自动加入环境绕过；手写 `noProxy` 优先。来源无效会保留最近成功的映射。撤销时设为 `"vpnIntranetSources": []`，等待同步后用原服务地址验证。

<a id="dynamic-hosts-bypass"></a>

## 让终端跟随 Gas Mask 或系统 hosts

需要把当前 hosts 里的别名加入环境绕过时，在设置文件中合并 `"noProxyHostsFile": "/etc/hosts"`。后台监听文件替换和编辑，提取有效 IP 对应的别名（包括公网映射），与手写 `noProxy` 合并。删除映射后自动撤销派生项。现有终端在下一次命令前刷新环境，新 GUI 进程在启动时继承。该选项影响遵循环境变量的程序，macOS 系统代理另有绕过列表。

<a id="commands"></a>

## 常用命令

| 想做什么 | 命令与作用范围 |
|---|---|
| 开关当前终端代理 | `proxy on`、`proxy off`。只影响当前 shell 和子进程。 |
| 查看正在跟随的 App 和端口 | `proxy status`。同时显示 TUN、系统代理和新 GUI 进程的环境。 |
| 核对分流规则或当前流量 | `proxy config verify`、`proxy audit`。切换订阅后先核验。 |
| 检查外网和 GUI | `proxy check` 检查当前 ChatGPT 公共端点；`proxy check --gui` 用新 GUI 进程探测。 |
| 临时给一个命令传递代理 | `proxy exec -- <命令>`。其他工具可以读取 `proxy env --json`。 |
| 恢复候选地区 | `proxy region list` 查看当前设置和支持的代码，`proxy region set US JP SG` 在指定地区一起择优，`proxy region reset` 取消限制。默认排除香港。仅影响下次预览和恢复。[完整用法](node-recovery.md#recovery-regions) |
| Antigravity 检测 | `proxy auto agy status` 查看状态，`on` / `off` 开关额外公开探测与本地地区报错检测，默认关闭。 |
| 检查及恢复节点 | `proxy plan` 预览，`proxy recover` 执行恢复，`proxy rollback` 回退节点选择。[恢复条件和频率](node-recovery.md#自动检测与恢复macos) |
| 管理后台功能 | `proxy auto status` 查自动恢复，`proxy monitor status` 查省流学习。对应子命令接受 `on`、`off`。 |
| 管理规则 | `proxy config plan`、`proxy config apply`、`proxy config verify`、`proxy config rollback`。FlClash 首次启用见 [FlClash 说明](flclash.md)。 |
| 导出手机配置 | `proxy export shadowrocket ...`，参数见 [Shadowrocket 说明](shadowrocket.md)。 |
| 回退安装或卸载集成 | `proxy setup --rollback` 回退最近一次安装事务；`proxy uninstall` 恢复工具管理的终端、后台和环境配置，保留私有备份。 |

<a id="low-consumption-and-following"></a>
<a id="boundaries-and-evidence"></a>
<a id="tun-and-company-vpn-coexistence"></a>

## 客户端跟随、TUN 和公司 VPN

同一时刻运行一个代理客户端；切换时先完全退出旧客户端，原生 Clash 还要断开其 VPN。后台按 App 身份、控制接口和监听端口归属识别当前客户端。多个客户端或都未运行时暂停跟随。AI 流量跟随主界面选中的节点，原订阅保留。托管切换和 30 秒回退是独立流程，见[客户端切换](client-switch.md)。

后台通过 App / 文件事件触发检查，另有 15 秒兜底；刚启动的就绪等待最多 15 秒。终端钩子复用本地环境文件，后台每分钟核对一次自己管理的八个大小写代理变量。已运行的 GUI 程序可能需要重新启动。缺少 Swift 事件辅助程序时会显示 `timer-fallback`。

TUN 状态来自运行中的控制接口。Verge 使用特权系统服务时也会核对实际内核和监听归属。若 `proxy status` 显示 `starting`，先看客户端与具体就绪错误。公司 VPN 的目标网段、网关和 DNS 依设备而异，按 [TUN 与 OpenVPN 配置说明](../../../README.md#tun-模式与-openvpn--公司内网共存)核对。复测内网用实际服务地址，复测外网用 `proxy check`，分别记录结果。
