// Pure helpers for the Wi-Fi link: the event ring between the ws task and the main loop, and the hello retry rule. No Arduino headers, so tools/host tests them.
#pragma once
#include <stddef.h>
#include <stdint.h>
namespace wsq {
struct WsEv { uint8_t type; char *data; };   // 1 connected, 2 disconnected, 3 text frame (malloc'd; the receiver frees it)
struct NoLock { void lock() {} void unlock() {} };
/** Fixed ring. Connect (1) and disconnect (2) events are never dropped while any data event can be dropped instead: when full, the oldest data event goes.
 *  push() returns a malloc'd pointer the caller must free (the dropped data), or nullptr. */
template <size_t N, class L = NoLock> struct EvRing {
  WsEv a[N]; size_t h = 0, n = 0; L lk; uint32_t droppedData = 0, droppedCtl = 0;
  char *push(WsEv e) {
    char *drop = nullptr;
    lk.lock();
    if (n == N) {
      size_t i = 0; bool found = false;
      for (; i < n; i++) if (a[(h + i) % N].type == 3) { found = true; break; }
      if (found) { drop = a[(h + i) % N].data; for (size_t j = i; j + 1 < n; j++) a[(h + j) % N] = a[(h + j + 1) % N]; n--; droppedData++; }
      else if (e.type == 3) { droppedData++; lk.unlock(); return e.data; }   // all slots hold control events: the new data is the one to lose
      else { h = (h + 1) % N; n--; droppedCtl++; }                             // all control, and one more control: only reachable if the main loop is dead
    }
    a[(h + n) % N] = e; n++;
    lk.unlock();
    return drop;
  }
  bool pop(WsEv &e) {
    lk.lock();
    if (!n) { lk.unlock(); return false; }
    e = a[h]; h = (h + 1) % N; n--;
    lk.unlock();
    return true;
  }
};
enum HelloAct { H_NONE = 0, H_RESEND = 1, H_RECONNECT = 2 };
/** Wi-Fi link up (TCP+TLS) but no welcome yet: resend hello every 5 s; after 3 hellos with no welcome, reconnect. */
static inline HelloAct helloAction(bool linkUp, bool welcomed, uint32_t now, uint32_t helloAt, int tries) {
  if (!linkUp || welcomed) return H_NONE;
  if ((uint32_t)(now - helloAt) <= 5000) return H_NONE;
  return tries >= 3 ? H_RECONNECT : H_RESEND;
}
}  // namespace wsq
