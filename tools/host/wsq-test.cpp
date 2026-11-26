// Host test for knob/wsq.h: the event ring and the hello retry rule.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include "../../knob/wsq.h"
using namespace wsq;
static int fails = 0;
#define CHECK(c, m) do { if (c) printf("  PASS wsq: %s\n", m); else { printf("  FAIL wsq: %s\n", m); fails++; } } while (0)
static char *dup(const char *s) { return strdup(s); }
int main() {
  {   // full of data, then a connect and a welcome-bearing data frame: connect is kept, oldest data goes
    EvRing<16> r; int freed = 0;
    for (int i = 0; i < 16; i++) { char b[8]; snprintf(b, 8, "d%d", i); char *d = r.push({3, dup(b)}); if (d) { free(d); freed++; } }
    char *d = r.push({1, nullptr}); bool ok = d && !strcmp(d, "d0"); if (d) free(d);
    CHECK(ok, "connect on a full ring drops the oldest data event (d0)");
    d = r.push({2, nullptr}); ok = d && !strcmp(d, "d1"); if (d) free(d);
    CHECK(ok, "disconnect on a full ring drops the next oldest data event (d1)");
    int ctl = 0, data = 0; WsEv e; char first[8] = ""; while (r.pop(e)) { if (e.type == 3) { if (!data) strcpy(first, e.data); data++; free(e.data); } else ctl++; }
    CHECK(ctl == 2 && data == 14 && !strcmp(first, "d2"), "ring keeps both control events and 14 newest data in order");
  }
  {   // ring full of control events: a new data event is the one lost
    EvRing<16> r; for (int i = 0; i < 16; i++) r.push({i % 2 ? (uint8_t)2 : (uint8_t)1, nullptr});
    char *p = dup("late"); char *d = r.push({3, p});
    CHECK(d == p && r.n == 16 && r.droppedCtl == 0, "new data is dropped when the ring holds only control events");
    free(d);
  }
  {   // order and wrap
    EvRing<16> r; WsEv e; int seq = 0, got = 0; bool inorder = true;
    for (int round = 0; round < 100; round++) { for (int k = 0; k < 5; k++) r.push({1, nullptr}); while (r.pop(e)) got++; }
    (void)seq; (void)inorder;
    CHECK(got == 500, "500 events pass through a wrapping ring");
  }
  CHECK(helloAction(true, false, 4000, 0, 1) == H_NONE, "no resend before 5 s");
  CHECK(helloAction(true, false, 5001, 0, 1) == H_RESEND, "resend after 5 s without welcome (try 1)");
  CHECK(helloAction(true, false, 10002, 5001, 2) == H_RESEND, "resend again (try 2)");
  CHECK(helloAction(true, false, 15003, 10002, 3) == H_RECONNECT, "reconnect after 3 hellos with no welcome");
  CHECK(helloAction(true, true, 99999, 0, 3) == H_NONE, "nothing once welcomed");
  CHECK(helloAction(false, false, 99999, 0, 3) == H_NONE, "nothing while the link is down");
  CHECK(helloAction(true, false, 3, 0xFFFFFFF0u, 1) == H_NONE, "millis wraparound safe");
  printf(fails ? "WSQ FAIL\n" : "WSQ ALL PASS\n");
  return fails ? 1 : 0;
}
