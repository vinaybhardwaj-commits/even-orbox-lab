// One line per check, a total at the end, exit 1 when any failed.
#pragma once
#include <cstdio>
#include <string>

static int passed = 0, failed = 0;
static void check(bool ok, const std::string &what) {
  if (ok) passed++;
  else { failed++; printf("  FAIL %s\n", what.c_str()); }
}
static int done(const char *name) { printf("%s: %d pass, %d fail\n", name, passed, failed); return failed ? 1 : 0; }
