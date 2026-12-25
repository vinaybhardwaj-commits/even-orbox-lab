// Fixed orders of events that the random runs do not reach without flash faults: a stored entry whose file cannot be deleted, the flash works again, a cancel.
// And an entry that is undone while its answer is lost and refused at the next send, with a power cut at every flash change.
// Judged by the same checks as every other run. usage: sim orders
#pragma once
static std::vector<std::vector<Action>> fixedOrders() {
  std::vector<std::vector<Action>> all;
  for (int how = 0; how < 2; how++)       // the cancel by knob, by touch
    for (int drop = 0; drop < 2; drop++)  // the link drops before the cancel, or not
    {
      std::vector<Action> l = {{A_LINK, 1, 0, 0}, {A_STORE, 0, 0, 0}, {A_FLASH, 2, 0, 0}, {A_LINK, 2, 0, 0}, {A_WAIT, 2, 0, 0}, {A_FLASH, 4, 0, 0}};
      if (drop) l.push_back({A_LINK, 0, 0, 0});
      l.push_back({A_ROW, 0, how, 0});
      l.push_back({A_WAIT, 2, 0, 0});
      all.push_back(l);
    }
  all.push_back({{A_SIGN, 1, 1, 0}, {A_SERVER, B_SILENT, 1, 0}, {A_STORE, 0, 0, 0}, {A_UNDO, 0, 0, 0}, {A_WAIT, 4, 0, 0}, {A_WAIT, 2, 0, 0}});
  // Slow answers and two entries: the ok of the first one comes while the second is on its way. It must go to its own number.
  all.push_back({{A_SERVER, B_NORMAL, 2, 4}, {A_STORE, 0, 0, 0}, {A_STORE, 1, 0, 0}, {A_WAIT, 4, 0, 0}, {A_SIGN, 1, 1, 0}, {A_WAIT, 4, 0, 0}, {A_WAIT, 4, 0, 0}});
  return all;
}
