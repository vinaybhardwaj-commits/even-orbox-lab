// Menu tree parsed from the spec section 1 JSON (same shape as src/lib/knob/types.ts). No vocabulary is hard-coded here.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <vector>

struct Node {
  enum Kind { LIST, ENTRY, ADJUST, LAST, CASE, SECTION } kind = LIST;
  String id, label, line, body, field, unit_label, line_template, icon;  // icon: Tabler icon name (SECTION only)
  bool direct = false;             // SECTION: one adjust node; a press on Home opens its Confirm at once (the loss totals)
  std::vector<double> options;
  std::vector<double> exact;       // the same options read from their JSON text (ArduinoJson keeps 0.2 as a float: as<double>() gives 0.2000000029); only the cursor message uses these
  int index = 0;
  std::vector<Node> children;
};

struct Menu {
  int v = 0, vocab = 0;
  String caseId, caseLabel;
  std::vector<int> offsets;
  bool signedRec = false;
  bool demo = false;               // the baked offline demo menu: its caseId starts with "demo:"; nothing from it is ever sent
  std::vector<Node> home;
};

static bool parseNode(JsonVariantConst jv, Node &n, int depth = 0) {
  if (depth > 6 || !jv.is<JsonObjectConst>()) return false;
  JsonObjectConst o = jv.as<JsonObjectConst>();
  const char *k = o["kind"] | "";
  if (!strcmp(k, "list")) n.kind = Node::LIST;
  else if (!strcmp(k, "entry")) n.kind = Node::ENTRY;
  else if (!strcmp(k, "adjust")) n.kind = Node::ADJUST;
  else if (!strcmp(k, "last")) n.kind = Node::LAST;
  else if (!strcmp(k, "case")) n.kind = Node::CASE;
  else if (!strcmp(k, "section")) n.kind = Node::SECTION;
  else return false;
  n.id = (const char *)(o["id"] | "");
  n.label = (const char *)(o["label"] | "");
  n.line = (const char *)(o["line"] | "");
  if (!o["body"].isNull()) serializeJson(o["body"], n.body);
  n.field = (const char *)(o["field"] | "");
  n.unit_label = (const char *)(o["unit_label"] | "");
  n.line_template = (const char *)(o["line_template"] | "");
  n.icon = (const char *)(o["icon"] | "");
  n.direct = o["direct"] | false;
  n.index = o["index"] | 0;
  for (JsonVariantConst v : o["options"].as<JsonArrayConst>()) { n.options.push_back(v.as<double>()); String t; serializeJson(v, t); n.exact.push_back(atof(t.c_str())); }
  for (JsonVariantConst c : o["children"].as<JsonArrayConst>()) {
    Node ch;
    if (parseNode(c, ch, depth + 1)) n.children.push_back(ch);
  }
  if (n.kind == Node::ADJUST && (n.options.empty() || n.index < 0 || n.index >= (int)n.options.size())) return false;
  if ((n.kind == Node::ADJUST || n.kind == Node::ENTRY) && !n.body.length()) return false;
  return true;
}

static bool loadMenuVar(JsonVariantConst d, Menu &m) {
  m = Menu();
  m.v = d["v"] | 0;
  m.vocab = d["vocab_version"] | 0;
  m.caseId = (const char *)(d["caseId"] | "");
  m.caseLabel = (const char *)(d["case"]["label"] | "");
  m.signedRec = d["signed"] | false;
  m.demo = d["demo"] | false;
  for (JsonVariantConst v : d["offsets"].as<JsonArrayConst>()) m.offsets.push_back(v.as<int>());
  if (m.offsets.empty()) m.offsets.push_back(0);
  for (JsonVariantConst c : d["home"].as<JsonArrayConst>()) {
    Node n;
    if (parseNode(c, n)) m.home.push_back(n);
  }
  if (m.v != 2 || m.home.empty()) return false;  // menu v2: Home is a list of sections
  for (const Node &n : m.home) if (n.kind != Node::SECTION) return false;
  return true;
}
static bool loadMenu(const char *json, Menu &m) {
  JsonDocument d;
  if (deserializeJson(d, json)) return false;
  return loadMenuVar(d.as<JsonVariantConst>(), m);
}
