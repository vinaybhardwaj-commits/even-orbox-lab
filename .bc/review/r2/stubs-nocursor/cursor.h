// ff256e3 is older than the cursor: an empty one.
#pragma once
namespace cursor { struct Tracker {}; struct Cur {}; static inline Cur fromNav(const nav::State &) { return Cur(); } }
