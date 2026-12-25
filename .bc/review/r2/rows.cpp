// Round 2, task 2: a restart with 1, 7 and 60 rows that need a look. What Home says, whether every row can be reached, opened, read and removed by the knob, and that
// the row on the glass is the row that is acted on, also while answers come in.
#include "actions.h"
static long wrong = 0; static void must(bool ok, const std::string &what) { if (!ok) { wrong++; printf("   ** %s\n", what.c_str()); } }
static std::string sel(const nav::Screen &s) { for (auto &i : s.items) if (i.selected) return i.text.c_str(); return "(none)"; }
int main() {
  for (int n : {1, 7, 60}) for (int kind = 0; kind < 2; kind++) {   // kind 0: refused entries; 1: half refused entries, half refused cancels
    freshWorld(); bootRealMenu = true; bootOnce(); drawn = lookAt(); waitFor(4000);
    int cancels = kind ? n / 2 : 0;
    if (kind && !cancels) continue;
    for (int k = 0; k < cancels; k++) { doStore(k % 3, 0); waitFor(700); }
    waitFor(1000); srv.cases["c1"].isSigned = true;
    for (int k = 0; k < cancels; k++) { net::undoReq((uint32_t)k + 1); nav::markUndone(ns, k + 1); waitFor(600); }
    for (int k = cancels; k < n; k++) { doStore(k % 3, k % 2 * 5 / 2 > 3 ? 0 : 0); waitFor(700); }
    goHome(); waitFor(3000);
    size_t looks = 0; for (auto &d : ns.done) looks += nav::needsLook(d);
    printf("\n%d rows that need a look (%d refused entries, %d refused cancels): made %zu\n", n, n - cancels, cancels, looks);
    int64_t before = T; powerCycle(3000); iterate(50);
    nav::Screen s = nav::screen(ns); printf("   first screen after the start: \"%s\" / \"%s\"\n", s.title.c_str(), std::string(s.value.c_str()).substr(0, 80).c_str()); (void)before;
    must(ns.mode.kind == nav::Mode::NOTICE && ns.mode.hasBody, "Home did not tell");
    waitFor(12000); must(ns.mode.kind == nav::Mode::HOME, "Home does not come back after 10 s");
    must(net::welcomed, "not linked"); waitFor(n * 700 + 5000);
    must(toLast(), "Last cannot be opened"); s = nav::screen(ns); printf("   Last: \"%s\"\n", s.title.c_str());
    std::vector<int> want; for (auto *d : nav::lastRows(ns)) want.push_back(d->seq); must((int)want.size() >= n, "Last has only " + std::to_string(want.size()) + " rows");
    int reached = 0; for (int k = 0; k < n; k++) {
      s = nav::screen(ns); const nav::Done *d = nullptr; for (auto &x : ns.done) if (x.seq == want[k]) d = &x;
      must(d && sel(s) == std::string((d->clock + " " + d->line).c_str()), "row " + std::to_string(k) + " shows " + sel(s));
      reached++; input(nav::Input::TURN, 1);
    }
    printf("   %d detents reach the last of them; every row showed its own entry\n", reached);
    // open and leave each from the top; a held row must open itself, a refused cancel tells and becomes ordinary
    int openedRight = 0; goHome(); toLast();
    for (int k = 0; k < n; k++) {
      std::vector<const nav::Done *> rows = nav::lastRows(ns); int at = -1; for (size_t j = 0; j < rows.size(); j++) if (rows[j]->seq == want[k]) at = (int)j; if (at < 0) { must(false, "row lost"); continue; }
      const nav::Done d = *rows[at]; while (ns.mode.i != at) input(nav::Input::TURN, ns.mode.i < at ? 1 : -1, "", 50);
      input(nav::Input::PRESS); s = nav::screen(ns); bool ok = std::string(s.value.c_str()).find((d.clock + " " + d.line).c_str()) == 0 && s.title == (d.status == 3 ? "Not sent" : "Not undone") && (d.status != 3 || ns.mode.seq == d.seq);
      openedRight += ok; must(ok, "opened \"" + std::string(s.title.c_str()) + "\" for " + std::to_string(d.seq)); input(nav::Input::TURN, 1); if (ns.mode.kind != nav::Mode::LAST) toLast();
    }
    looks = 0; for (auto &d : ns.done) looks += nav::needsLook(d); printf("   opened and read: %d; still to look at: %zu (refused entries stay)\n", openedRight, looks);
    // remove one in the middle while the server answers
    goHome(); toLast(); std::vector<const nav::Done *> rows = nav::lastRows(ns); int mid = 0; for (size_t j = 0; j < rows.size(); j++) if (rows[j]->status == 3) { mid = (int)j; if (j >= rows.size() / 2) break; }
    int victim = rows[mid]->seq; while (ns.mode.i != mid) input(nav::Input::TURN, 1, "", 50); size_t files = flash.files.size(); input(nav::Input::PRESS); input(nav::Input::HOLD); waitFor(4000);
    must(!flash.files.count(Queue::path((uint32_t)victim).c_str()) && flash.files.size() >= files - 1, "Remove did not delete entry " + std::to_string(victim)); std::string w = agree(); must(w.empty(), w); printf("   Remove deleted entry %d and no other\n", victim);
  }
  printf("\n%ld things wrong\n", wrong); return wrong != 0;
}
