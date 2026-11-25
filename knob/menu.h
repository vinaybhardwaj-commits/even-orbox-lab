// Menu tree parsed from the spec section 1 JSON. No vocabulary is hard-coded here.
#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>
#include <vector>

struct Node {
  enum Kind { LIST, ENTRY, ADJUST, LAST, CASE } kind = LIST;
  String id, label, line, body, field, unit_label, line_template;
  std::vector<float> options;
  int index = 0;
  std::vector<Node> children;
};

struct Menu {
  int v = 0;
  String vocab, caseId, caseLabel;
  std::vector<int> offsets;
  std::vector<Node> home;
};

static bool parseNode(JsonVariantConst jv, Node &n, int depth = 0) {
  if (depth > 4 || !jv.is<JsonObjectConst>()) return false;
  JsonObjectConst o = jv.as<JsonObjectConst>();
  const char *k = o["kind"] | "";
  if (!strcmp(k, "list")) n.kind = Node::LIST;
  else if (!strcmp(k, "entry")) n.kind = Node::ENTRY;
  else if (!strcmp(k, "adjust")) n.kind = Node::ADJUST;
  else if (!strcmp(k, "last")) { n.kind = Node::LAST; n.label = "Last"; }
  else if (!strcmp(k, "case")) { n.kind = Node::CASE; n.label = "Case"; }
  else return false;
  n.id = (const char *)(o["id"] | "");
  if (o["label"].is<const char *>()) n.label = (const char *)o["label"];
  n.line = (const char *)(o["line"] | "");
  if (!o["body"].isNull()) serializeJson(o["body"], n.body);
  n.field = (const char *)(o["field"] | "");
  n.unit_label = (const char *)(o["unit_label"] | "");
  n.line_template = (const char *)(o["line_template"] | "");
  n.index = o["index"] | 0;
  for (JsonVariantConst v : o["options"].as<JsonArrayConst>()) n.options.push_back(v.as<float>());
  for (JsonVariantConst c : o["children"].as<JsonArrayConst>()) {
    Node ch;
    if (parseNode(c, ch, depth + 1)) n.children.push_back(ch);
  }
  if (n.kind == Node::ADJUST && (n.options.empty() || n.index < 0 || n.index >= (int)n.options.size())) return false;
  return true;
}

static bool loadMenu(const char *json, Menu &m) {
  JsonDocument d;
  if (deserializeJson(d, json)) return false;
  m = Menu();
  m.v = d["v"] | 0;
  m.vocab = (const char *)(d["vocab_version"] | "");
  m.caseId = (const char *)(d["caseId"] | "");
  m.caseLabel = (const char *)(d["case"]["label"] | "");
  for (JsonVariantConst v : d["offsets"].as<JsonArrayConst>()) m.offsets.push_back(v.as<int>());
  if (m.offsets.empty()) m.offsets.push_back(0);
  for (JsonVariantConst c : d["home"].as<JsonArrayConst>()) {
    Node n;
    if (parseNode(c, n)) m.home.push_back(n);
  }
  return m.v == 1 && m.home.size() > 0;
}
