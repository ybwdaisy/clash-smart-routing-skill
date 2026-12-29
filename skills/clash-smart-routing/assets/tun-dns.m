// macOS: scope only the verified Tailscale DNS service while Verge TUN is up.
// Run as a separate launchd job. Neither the CLI nor the GUI is a rollback dependency.
#import <Foundation/Foundation.h>
#import <SystemConfiguration/SystemConfiguration.h>
#include <arpa/inet.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <libproc.h>
#include <signal.h>
#include <sys/stat.h>
#include <unistd.h>
#include <grp.h>
#include <mach/mach_time.h>

#ifndef DNS_TEST
#define INSTALL @"/Library/PrivilegedHelperTools/local.clash-tun-split/guard"
#define STATUS @"/var/run/local.clash-tun-split.status"
#define JOURNAL @"/var/db/local.clash-tun-split.plist"
#endif
#define BUDGET_SECONDS 20
static SCDynamicStoreRef store;
static volatile sig_atomic_t stopping;
static void quit(int n) { (void)n; stopping = 1; }
static double now(void) {
    mach_timebase_info_data_t info;
    mach_timebase_info(&info);
    return (double)mach_continuous_time() * info.numer / info.denom / 1e9;
}

static NSString *dnsKey(NSString *sid) {
    return [NSString stringWithFormat:@"State:/Network/Service/%@/DNS", sid];
}
static NSString *interfaceKey(NSString *sid) {
    return [NSString stringWithFormat:@"Setup:/Network/Service/%@/Interface", sid];
}
static BOOL validID(NSString *sid) {
    return [sid isKindOfClass:NSString.class] && [[NSUUID alloc] initWithUUIDString:sid] != nil;
}
static BOOL validDevice(NSString *device) {
    return [device isKindOfClass:NSString.class] && [device hasPrefix:@"utun"] && device.length > 4 &&
        [[device substringFromIndex:4] rangeOfCharacterFromSet:NSCharacterSet.decimalDigitCharacterSet.invertedSet].location == NSNotFound;
}
static BOOL isTailscale(NSDictionary *snapshot, NSString *sid) {
    NSDictionary *dns = snapshot[dnsKey(sid)];
    return validID(sid) && [dns[@"ConfirmedServiceID"] isEqual:sid] &&
        validDevice(dns[@"InterfaceName"]) && [dns[@"ServerAddresses"] containsObject:@"100.100.100.100"] &&
        [snapshot[interfaceKey(sid)][@"SubType"] isEqual:@"io.tailscale.ipn.macsys"];
}
static NSString *identify(NSDictionary *snapshot) {
    NSString *found = nil;
    for (NSString *key in snapshot) {
        if (![key hasSuffix:@"/DNS"]) continue;
        NSString *sid = snapshot[key][@"ConfirmedServiceID"];
        if (!validID(sid) || ![key isEqual:dnsKey(sid)] || !isTailscale(snapshot, sid)) continue;
        if (found) return nil;
        found = sid;
    }
    return found;
}
static NSDictionary *scoped(NSDictionary *old) {
    NSArray *domains = old[@"SupplementalMatchDomains"];
    if (![domains isKindOfClass:NSArray.class] || ![domains containsObject:@""] ||
        old[@"SupplementalMatchOrders"]) return nil;
    NSMutableArray *keep = [domains mutableCopy];
    [keep removeObject:@""];
    BOOL magic = NO;
    for (NSString *domain in keep) {
        if (![domain isKindOfClass:NSString.class] || [domain isEqual:@"."]) return nil;
        NSString *name = domain.lowercaseString;
        if ([name hasSuffix:@".ts.net."] || [name hasSuffix:@".ts.net"]) magic = YES;
    }
    if (!magic) return nil;
    NSMutableDictionary *result = [old mutableCopy];
    result[@"SupplementalMatchDomains"] = keep;
    return result;
}
static NSString *primary(NSDictionary *snapshot) {
    NSString *sid = snapshot[@"State:/Network/Global/IPv4"][@"PrimaryService"];
    if (!validID(sid)) return nil;
    for (NSString *kind in @[@"Setup", @"State"]) {
        NSString *key = [NSString stringWithFormat:@"%@:/Network/Service/%@/DNS", kind, sid];
        NSString *ip = [snapshot[key][@"ServerAddresses"] firstObject];
        if (!ip) continue;
        struct in_addr a;
        if (![ip isKindOfClass:NSString.class] || inet_pton(AF_INET, ip.UTF8String, &a) != 1) return nil;
        return ip;
    }
    return nil;
}
static NSDictionary *snapshot(void) {
    NSArray *patterns = @[@"State:/Network/Service/[^/]+/DNS", @"Setup:/Network/Service/[^/]+/DNS",
                          @"Setup:/Network/Service/[^/]+/Interface"];
    return CFBridgingRelease(SCDynamicStoreCopyMultiple(store, (__bridge CFArrayRef)@[@"State:/Network/Global/IPv4"],
                                                        (__bridge CFArrayRef)patterns));
}
static BOOL replace(NSString *sid, NSDictionary *from, NSDictionary *to) {
    if (!validID(sid)) return NO;
    NSString *name = dnsKey(sid);
    CFStringRef key = (__bridge CFStringRef)name;
    NSDictionary *live = CFBridgingRelease(SCDynamicStoreCopyValue(store, key));
    if (![live isEqual:from]) return NO;
    return SCDynamicStoreSetValue(store, key, (__bridge CFDictionaryRef)to);
}
static void report(NSString *message) {
    static NSString *previous;
    if ([message isEqual:previous]) return;
    previous = [message copy];
    if ([[message stringByAppendingString:@"\n"] writeToFile:STATUS atomically:YES encoding:NSUTF8StringEncoding error:NULL])
        chmod(STATUS.fileSystemRepresentation, 0644);
}
static BOOL mihomo(int pid) {
    char file[PROC_PIDPATHINFO_MAXSIZE] = {0};
    return pid > 1 && proc_pidpath(pid, file, sizeof(file)) > 0 &&
        (!strcmp(file, "/Library/Application Support/clash-verge-service/cores/verge-mihomo") ||
         !strcmp(file, "/Applications/Clash Verge.app/Contents/MacOS/verge-mihomo"));
}
static BOOL core(void) {
    static int lastPID;
    if (mihomo(lastPID)) return YES;
    int pids[8192], count = proc_listpids(PROC_ALL_PIDS, 0, pids, sizeof(pids)) / (int)sizeof(int);
    for (int i = 0; i < count; i++) {
        if (mihomo(pids[i])) { lastPID = pids[i]; return YES; }
    }
    return NO;
}
static NSString *tun(void) {
    struct ifaddrs *list = NULL;
    if (getifaddrs(&list)) return nil;
    NSString *found = nil;
    for (struct ifaddrs *p = list; p; p = p->ifa_next) {
        if (!p->ifa_addr || p->ifa_addr->sa_family != AF_INET || !(p->ifa_flags & IFF_UP)) continue;
        uint32_t addr = ntohl(((struct sockaddr_in *)p->ifa_addr)->sin_addr.s_addr);
        if ((addr >> 16) != 0xc612) continue;  // supported fake-IP range 198.18.0.0/16
        NSString *device = [NSString stringWithUTF8String:p->ifa_name];
        if (!validDevice(device)) continue;
        if (found && ![found isEqual:device]) { found = nil; break; }
        found = device;
    }
    freeifaddrs(list);
    return found;
}

// Journal the exact before/after pair, and never resurrect a disconnected service.
static BOOL restore(NSDictionary *journal) {
    if (!journal) return ![NSFileManager.defaultManager fileExistsAtPath:JOURNAL];
    NSString *sid = journal[@"service"];
    if (!validID(sid) || ![scoped(journal[@"before"]) isEqual:journal[@"managed"]]) return NO;
    NSDictionary *live = snapshot();
    if (!live) return NO;
    if ([live[dnsKey(sid)] isEqual:journal[@"managed"]]) {
        if (!isTailscale(live, sid) || !replace(sid, journal[@"managed"], journal[@"before"])) return NO;
    }
    return unlink(JOURNAL.fileSystemRepresentation) == 0 || errno == ENOENT;
}

// Probes have no access to user config, proxy environment, accounts or shell commands.
static NSTask *start(NSString *binary, NSArray *args, NSPipe *out) {
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:binary];
    task.arguments = args;
    task.environment = @{@"PATH":@"/usr/bin:/bin:/usr/sbin:/sbin", @"LC_ALL":@"C", @"HOME":@"/var/empty"};
    task.standardOutput = out ? out : NSFileHandle.fileHandleWithNullDevice;
    task.standardError = NSFileHandle.fileHandleWithNullDevice;
    task.standardInput = NSFileHandle.fileHandleWithNullDevice;
    return [task launchAndReturnError:NULL] ? task : nil;
}
static NSString *output(NSString *cmd, NSArray *args) {
    NSPipe *pipe = [NSPipe pipe];
    NSTask *task = start(cmd, args, pipe);
    if (!task) return nil;
    NSData *data = [pipe.fileHandleForReading readDataToEndOfFile];
    [task waitUntilExit];
    if (task.terminationStatus != 0) return nil;
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}
static BOOL probe(BOOL initial, NSString *resolver, NSString *dev, NSString *port) {
    if (geteuid() == 0 && (setgroups(0, NULL) || setgid(65534) || setuid(65534))) return NO;
    NSString *route = output(@"/sbin/route", @[@"-n", @"get", resolver]);
    if (![route containsString:[NSString stringWithFormat:@"interface: %@\n", dev]]) return NO;
    NSString *ip = output(@"/usr/bin/dig", @[@"+tries=1", @"+time=2", @"+short",
                                            [@"@" stringByAppendingString:resolver], @"chatgpt.com", @"A"]);
    if (![ip hasPrefix:@"198.18."]) return NO;
    if (initial) return YES;
    for (int i = 0; i < 3; i++) {
        NSString *dns = output(@"/usr/bin/dscacheutil", @[@"-q", @"host", @"-a", @"name", @"chatgpt.com"]);
        if ([dns containsString:@"ip_address: 198.18."]) break;
        if (i == 2) return NO;
        usleep(600000);
    }
    NSArray *common = @[@"-q", @"-sSI", @"--max-time", @"4", @"--connect-timeout", @"3",
                         @"-o", @"/dev/null", @"-w", @"%{http_code}"];
    NSString *proxy = [@"http://127.0.0.1:" stringByAppendingString:port];
    for (NSArray *path in @[@[@"--noproxy", @"*"], @[@"--noproxy", @"", @"-x", proxy]]) {
        NSArray *args = [[common arrayByAddingObjectsFromArray:path] arrayByAddingObject:@"https://chatgpt.com/robots.txt"];
        if (![output(@"/usr/bin/curl", args) isEqual:@"200"]) return NO;
    }
    return YES;
}
static BOOL bounded(BOOL initial, NSString *resolver, NSString *dev, NSString *port, double deadline) {
    NSTask *task = start(INSTALL, @[initial ? @"pre" : @"post", resolver, dev, port], nil);
    if (!task) return NO;
    while (task.running && now() < deadline && !stopping) usleep(100000);
    if (task.running) { [task terminate]; return NO; }
    return !stopping && now() < deadline && task.terminationStatus == 0;
}

// A journal is authoritative only while the service, device and exact DNS value still match.
static BOOL matches(NSDictionary *journal, NSDictionary *live, NSString *dev) {
    NSString *sid = identify(live);
    return [sid isEqual:journal[@"service"]] && [dev isEqual:journal[@"dev"]] &&
        [primary(live) isEqual:journal[@"dns"]] && [live[dnsKey(sid)] isEqual:journal[@"managed"]];
}
static NSDictionary *candidate(NSDictionary *live, NSString *dev) {
    NSString *sid = identify(live), *dns = primary(live);
    if (!sid || !dns || !dev) return nil;
    NSDictionary *before = live[dnsKey(sid)], *next = scoped(before);
    if (!next || [dev isEqual:before[@"InterfaceName"]]) return nil;
    return @{@"service":sid, @"before":before, @"managed":next, @"dns":dns, @"dev":dev};
}
static BOOL activate(NSDictionary *plan, NSString *port) {
    // The supervisor stays independent of the potentially blocking resolver and HTTP work.
    double deadline = now() + BUDGET_SECONDS;
    if (![plan writeToFile:JOURNAL atomically:YES]) return NO;
    if (!replace(plan[@"service"], plan[@"before"], plan[@"managed"])) return NO;
    report(@"checking: rollback armed");
    usleep(900000);
    if (!bounded(NO, plan[@"dns"], plan[@"dev"], port, deadline) ||
        !matches(plan, snapshot(), tun()) || !core() || stopping || now() >= deadline) return NO;
    NSMutableDictionary *done = [plan mutableCopy];
    done[@"verified"] = @YES;
    return [done writeToFile:JOURNAL atomically:YES];
}
static int run(NSString *port) {
    signal(SIGTERM, quit); signal(SIGINT, quit); signal(SIGHUP, quit);
    NSDictionary *saved = [NSDictionary dictionaryWithContentsOfFile:JOURNAL];
    if (!saved && [NSFileManager.defaultManager fileExistsAtPath:JOURNAL]) {
        report(@"paused: unreadable journal"); return 2;
    }
    BOOL hold = NO;
    int attempts = 0;
    double last = 0, retry = 0;
    if (saved && ![saved[@"verified"] boolValue]) {
        if (!restore(saved)) return 2;
        saved = nil;
        hold = YES;
        report(@"rolled-back: interrupted verification");
    }
    while (!stopping) { @autoreleasepool {
        NSDictionary *live = snapshot();
        if (!live) { report(@"waiting: DNS store unavailable"); sleep(1); continue; }
        NSString *dev = tun();
        BOOL active = dev && identify(live) && primary(live) && core();
        if (saved && (!active || !matches(saved, live, dev))) {
            if (!restore(saved)) { report(@"restore pending"); sleep(1); continue; }
            saved = nil;
            continue; // rediscover the new service and resolver, not the pre-restore snapshot
        }
        if (!active) {
            hold = NO;
            attempts = 0;
            retry = 0;
            report(@"standby: waiting for both tunnels");
        } else if (saved) {
            report(@"active: split DNS verified");
        } else if (!hold && now() >= retry) {
            NSDictionary *plan = candidate(live, dev);
            if (!plan) {
                report(@"standby: already scoped or unsupported");
            } else if (now() - last < 30 && attempts >= 2) {
                hold = YES;
                report(@"paused: external DNS rewrite");
            } else if (!bounded(YES, plan[@"dns"], dev, port, now() + 5)) {
                retry = now() + 60;
                report(@"standby: TUN DNS not ready");
            } else if (!stopping && [plan isEqual:candidate(snapshot(), tun())] && core()) {
                if (now() - last >= 30) attempts = 0;
                attempts++;
                last = now();
                if (activate(plan, port)) {
                    saved = plan;
                    report(@"active: split DNS verified");
                } else {
                    if (!restore(plan)) return 4;
                    hold = YES;
                    report(@"rolled-back: verification failed");
                }
            }
        }
        if (!stopping) sleep(5);
    }}
    if (!restore(saved)) return 5;
    report(@"stopped: restored");
    return 0;
}

#ifndef DNS_TEST
int main(int argc, char **argv) { @autoreleasepool {
    umask(077);
    if (argc < 2) return 2;
    NSString *action = @(argv[1]), *port = @(argv[argc - 1]);
    if (argc > 2 && (port.integerValue < 1 || port.integerValue > 65535 ||
                     ![port isEqual:@(port.integerValue).stringValue])) return 2;
    if (argc == 5 && ([action isEqual:@"pre"] || [action isEqual:@"post"])) {
        struct in_addr addr;
        if (!validDevice(@(argv[3])) || inet_pton(AF_INET, argv[2], &addr) != 1) return 2;
        return probe([action isEqual:@"pre"], @(argv[2]), @(argv[3]), port) ? 0 : 1;
    }
    store = SCDynamicStoreCreate(NULL, CFSTR("local.clash-tun-split"), NULL, NULL);
    if (!store) return 1;
    if (argc == 2 && [action isEqual:@"inspect"]) {
        NSDictionary *live = snapshot();
        NSString *dev = tun(), *sid = identify(live), *ip = primary(live);
        NSDictionary *observation = @{@"verge":@(core()), @"tun":dev ?: @"", @"primary":ip ?: @"",
            @"tailscale":@(sid != nil ? YES : NO), @"eligible":@(candidate(live, dev) != nil ? YES : NO)};
        NSData *data = [NSJSONSerialization dataWithJSONObject:observation options:0 error:NULL];
        fwrite(data.bytes, 1, data.length, stdout);
        return 0;
    }
    if (getuid() != 0) return 2;
    if (argc == 2 && [action isEqual:@"restore"])
        return restore([NSDictionary dictionaryWithContentsOfFile:JOURNAL]) ? 0 : 1;
    if (argc == 3 && [action isEqual:@"run"]) return run(port);
    return 2;
}}
#endif
