// The same flash under the new and the older firmware (build the older one with its folder and -DOLDFW).
// compat-new make-new <file> ; compat-old run <file>       what the older firmware does with held files
// compat-new make-old <file> ; compat-new run <file>       what the new firmware does with files of the older one
#include "model.h"
#include <fstream>
static void save(const char *p) { JsonDocument d; for (auto &k : flash.files) d["f"][k.first] = k.second; for (auto &k : nvs) d["n"][k.first] = k.second; for (auto &r : srv.rec) { JsonObject o = d["r"][std::to_string(r.first)].to<JsonObject>(); o["c"] = r.second.caseId; o["b"] = r.second.body; o["t"] = r.second.t; o["v"] = r.second.voided; } d["T"] = T; std::ofstream f(p); serializeJson(d, f); }
static void load(const char *p) { std::ifstream f(p); JsonDocument d; deserializeJson(d, f); for (JsonPair k : d["f"].as<JsonObject>()) flash.files[k.key().c_str()] = k.value().as<const char *>(); for (JsonPair k : d["n"].as<JsonObject>()) nvs[k.key().c_str()] = k.value().as<const char *>(); T = d["T"].as<long long>(); for (JsonPair k : d["r"].as<JsonObject>()) srv.rec[(uint32_t)atol(k.key().c_str())] = {(const char *)k.value()["c"], (const char *)k.value()["b"], k.value()["t"].as<long long>(), 0, T - 3600000, k.value()["v"] | false}; flash.dirs.insert("/q"); }
static void world() {
  T = 1798200000000LL; srv.cases["c1"].label = "Case c1"; srv.cases["c2"].label = "Case c2"; setActive("c1");
  Preferences c; c.begin("cfg"); c.putString("name", "k"); c.putString("token", "t"); c.putString("wifi_ssid_1", "theatre"); c.putString("wifi_psk_1", "12345678"); c.putString("gw_url_1", "wss://gw/ws"); c.putString("gw_net_1", "theatre"); c.putInt("net", 2); Serial.capture = &serialText;
}
static void waitMs(uint32_t ms) { for (uint32_t t = 0; t < ms; t += 50) iterate(50); }
static void files() { for (auto &k : flash.files) if (k.first != "/log.txt") printf("    %s %s\n", k.first.c_str(), k.second.substr(0, 230).c_str()); }
static void put(uint32_t s, const char *caseId, const char *extra, bool time = true, uint32_t boot = 0) {
  flash.files[Queue::path(s).c_str()] = "{\"seq\":" + std::to_string(s) + ",\"caseId\":\"" + caseId + "\",\"line\":\"Line " + std::to_string(s) + "\",\"off\":0,\"up_ms\":5000,\"boot\":" + std::to_string(boot) + ",\"clock\":" + (time ? "true,\"t_ms\":" + std::to_string((long long)(T + (int64_t)s * 1000)) : std::string("false")) + ",\"body\":{\"entry\":{\"group\":\"drug\",\"entry\":\"alpha\"}}" + extra + "}";
}
int main(int argc, char **argv) {
  std::string cmd = argc > 2 ? argv[1] : ""; std::vector<std::string> t; traceTo = &t;
  if (cmd == "make-new") {   // 1 held case_closed, 2 held record_signed, 3 held time unknown, 4 waits, 5 waits and was undone (may have been sent)
    world(); flash.dirs.insert("/q");
    put(1, "c0", ",\"label\":\"Case c0\",\"held\":true,\"why\":\"case_closed\""); put(2, "c1", ",\"label\":\"Case c1\",\"held\":true,\"why\":\"record_signed\""); put(3, "c1", ",\"unk\":true,\"held\":true,\"why\":\"time unknown\"", false);
    put(4, "c1", ",\"label\":\"Case c1\""); put(5, "c1", ",\"label\":\"Case c1\""); flash.files["/undo.json"] = "[5]"; nvs["knobq/seq"] = "5"; nvs["knobq/boot"] = "9"; T += 60000; save(argv[2]); return 0;
  }
  if (cmd == "make-old") {   // 1 waits, 2 unk without held, 3 empty file (power cut in push), 4 waits without a time, 5 stored with an undo waiting
    world(); flash.dirs.insert("/q");
    put(1, "c1", ""); put(2, "c1", ",\"unk\":true", false); flash.files["/q/0000000003.json"] = ""; put(4, "c1", "", false, 9); flash.files["/undo.json"] = "[5]"; nvs["knobq/seq"] = "5"; nvs["knobq/boot"] = "9";
    srv.rec[5] = {"c1", "{}", T, 0, T}; T += 60000; save(argv[2]); return 0;
  }
  if (cmd != "run") return 2;
  world(); load(argv[2]);
  printf("  flash before:\n"); files();
  bootOnce(); drawn = lookAt();
  printf("  rows in Last right after the start: "); for (auto &d : ns.done) printf("[%d status %d%s%s] ", d.seq, d.status, d.undone ? " undone" : "", d.error.length() ? (" " + std::string(d.error.c_str())).c_str() : ""); printf("(%u)\n", (unsigned)ns.done.size());
  waitMs(60000);
  for (auto &x : t) if (x.find("entry") != std::string::npos || x.find("undo") != std::string::npos || x.find("remove") != std::string::npos) printf("  %s\n", x.c_str());
  printf("  flash after one minute of link:\n"); files();
  printf("  record: "); for (auto &r : srv.rec) printf("%u%s ", r.first, r.second.voided ? "(voided)" : ""); printf("\n  Last: "); for (auto &d : ns.done) printf("[%d status %d%s] ", d.seq, d.status, d.undone ? " undone" : ""); printf("\n");
}
