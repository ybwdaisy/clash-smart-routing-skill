// In-memory Dynamic Store. No DNS, root access, user paths or launchd required.
#import <Foundation/Foundation.h>
#import <SystemConfiguration/SystemConfiguration.h>
#include <assert.h>
#include <unistd.h>
static NSMutableDictionary *db;
static NSString *executable;
static int writes;
static CFDictionaryRef copySnapshot(void) { return CFBridgingRetain([db copy]); }
static CFPropertyListRef readValue(CFStringRef key) { return CFBridgingRetain(db[(__bridge NSString *)key]); }
static Boolean writeValue(CFStringRef key, CFDictionaryRef value) {
    writes++;
    db[(__bridge NSString *)key] = (__bridge NSDictionary *)value;
    return true;
}
#define DNS_TEST 1
#define SCDynamicStoreCopyMultiple(store,keys,patterns) copySnapshot()
#define SCDynamicStoreCopyValue(store,key) readValue(key)
#define SCDynamicStoreSetValue(store,key,value) writeValue(key,value)
#define INSTALL executable
#define STATUS @"./status"
#define JOURNAL @"./journal"
#include "../../skills/clash-smart-routing/assets/tun-dns.m"

int main(int argc, char **argv) { @autoreleasepool {
    // Simulate a blocked child, never touch the real network.
    if (argc > 1) { sleep(35); return 1; }
    executable = @(argv[0]);
    NSString *sid = NSUUID.UUID.UUIDString, *other = NSUUID.UUID.UUIDString;
    NSString *primaryID = NSUUID.UUID.UUIDString;
    NSDictionary *original = @{@"InterfaceName":@"utun47", @"ConfirmedServiceID":sid,
        @"ServerAddresses":@[@"100.100.100.100"], @"SearchDomains":@[@"lan.test"],
        @"SupplementalMatchDomains":@[@"", @"sample.ts.net.", @"lan.test."], @"unrelated":@42};
    db = [@{dnsKey(sid):original, interfaceKey(sid):@{@"SubType":@"io.tailscale.ipn.macsys"},
            @"State:/Network/Global/IPv4":@{@"PrimaryService":primaryID},
            dnsKey(primaryID):@{@"ServerAddresses":@[@"192.0.2.53"]}} mutableCopy];
    NSDictionary *plan = candidate(snapshot(), @"utun99");
    assert([plan[@"service"] isEqual:sid]);
    assert([plan[@"dns"] isEqual:@"192.0.2.53"]);
    NSMutableDictionary *expected = [original mutableCopy];
    expected[@"SupplementalMatchDomains"] = @[@"sample.ts.net.", @"lan.test."];
    assert([plan[@"managed"] isEqual:expected]);
    assert(!candidate(db, @"utun47") && !candidate(db, nil));
    assert(!scoped(expected));
    assert(!scoped(@{@"SupplementalMatchDomains":@[@""]}));
    NSMutableDictionary *copy = [original mutableCopy];
    copy[@"SupplementalMatchOrders"] = @[@1, @2, @3];
    assert(!scoped(copy));
    copy = [original mutableCopy];
    copy[@"ConfirmedServiceID"] = other;
    db[dnsKey(other)] = copy;
    db[interfaceKey(other)] = db[interfaceKey(sid)];
    assert(!candidate(db, @"utun99"));
    [db removeObjectForKey:dnsKey(other)];
    assert(restore(plan) && writes == 0);
    db[dnsKey(sid)] = expected;
    assert(matches(plan, db, @"utun99") && !matches(plan, db, @"utun93"));
    assert(restore(plan) && writes == 1 && [db[dnsKey(sid)] isEqual:original]);
    db[dnsKey(sid)] = @{@"owner":@"external"};
    assert(!replace(sid, original, expected));
    assert(restore(plan) && writes == 1 && [db[dnsKey(sid)][@"owner"] isEqual:@"external"]);
    [db removeObjectForKey:dnsKey(sid)];
    assert(restore(plan) && writes == 1 && !db[dnsKey(sid)]);
    db[dnsKey(sid)] = original;
    assert(BUDGET_SECONDS == 20);
    double t = now();
    assert(!activate(plan, @"8081"));
    assert([db[dnsKey(sid)] isEqual:expected]);
    NSDictionary *pending = [NSDictionary dictionaryWithContentsOfFile:JOURNAL];
    assert([pending isEqual:plan]);
    assert(restore(pending) && [db[dnsKey(sid)] isEqual:original]);
    double elapsed = now() - t;
    assert(elapsed >= BUDGET_SECONDS && elapsed < 30);
    printf("blocked probe restored in %.2fs\n",elapsed);
    return 0;
}}
