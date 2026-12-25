// How many files the main loop opens and changes for one event, with N held entries on flash.
#include "actions.h"
static long o0, c0;
static void mark() { o0 = flash.opens; c0 = flash.changes; }
static std::string took() { char b[40]; snprintf(b, sizeof b, "%4ld / %3ld", flash.opens - o0, flash.changes - c0); return b; }
static void one(uint32_t dt = 50) { iterate(dt); }
int main() {
  std::vector<std::string> names; std::map<std::string, std::vector<std::string>> table; std::vector<int> counts = {0, 10, 100};
  auto put = [&](const std::string &n, const std::string &v) { if (!table.count(n)) names.push_back(n); table[n].push_back(v); };
  for (int n : counts) {
    freshWorld(); bootOnce(); drawn = lookAt(); waitFor(4000);
    for (int k = 0; k < n; k++) { uint32_t s = Q.bump(); Q.push(s, "c9", "{\"entry\":{\"group\":\"event\",\"entry\":\"x\"}}", "Held entry", 0, 0, T, "Case c9"); JsonDocument d; Q.get(s, d); d["held"] = true; d["why"] = "case_closed"; Q.put(s, d); }
    mark(); T += 5000; bootOnce(); drawn = lookAt(); put("start (setup)", took());
    sock.reachable = false; waitFor(3000);
    mark(); waitFor(10000); put("10 s without a link", took());
    sock.reachable = true;
    while (!net::synced) { mark(); one(); } put("first welcome, one loop pass", took());
    mark(); waitFor(120000); put("the 2 min after a welcome (each held entry is sent and refused again)", took());
    mark(); waitFor(60000); put("1 min of idle with a link", took());
    mark(); while (net::out.kind) one(); doStore(0, 0); put("a press, entry sent, stored (all passes)", took());
    waitFor(3000);
    srv.b.kind = B_SILENT; srv.b.left = 99; doStore(0, 0); waitFor(600); uint32_t s = presses.back().seq;
    mark(); { std::string a = ackOk(s, false); net::onFrame(a.c_str()); } put("  ack ok, one pass", took());
    doStore(0, 0); waitFor(600); s = presses.back().seq;
    mark(); { std::string a = ackErr(s, "case_closed", false); net::onFrame(a.c_str()); } put("  first refusal, one pass", took());
    mark(); { std::string a = ackErr(s, "case_closed", false); net::onFrame(a.c_str()); } put("  the same refusal again, one pass", took());
    mark(); net::undoReq(s); put("  Remove a held entry, one pass", took());
    doStore(0, 0); s = presses.back().seq; waitFor(600); mark(); net::undoReq(s); put("  undo of a sent entry, one pass", took());
  }
  printf("files opened for reading / changes to the flash\n%-75s", ""); for (int n : counts) printf("  %8d held", n); printf("\n");
  for (auto &k : names) { printf("%-75s", k.c_str()); for (auto &v : table[k]) printf("  %13s", v.c_str()); printf("\n"); }
}
