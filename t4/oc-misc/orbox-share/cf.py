import json, os, sys, urllib.request
TOK = open(os.path.expanduser("~/.claude/secrets/cloudflare_api_token")).read().strip()
ACC = "c7f665855e6e4d22090000b0397c4d0d"
def call(method, path, body=None):
    req = urllib.request.Request("https://api.cloudflare.com/client/v4" + path, method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + TOK, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return json.load(r)
    except urllib.error.HTTPError as e:
        return json.load(e)
if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "survey":
        z = call("GET", "/zones?name=llmvinayminihome.uk")
        print("zone ok:", z.get("success"), [ (x["id"], x["name"]) for x in z.get("result") or []], z.get("errors"))
        a = call("GET", f"/accounts/{ACC}/access/apps")
        print("apps ok:", a.get("success"), a.get("errors"))
        for x in a.get("result") or []: print(" app", x.get("id"), x.get("name"), x.get("domain"), x.get("type"))
        p = call("GET", f"/accounts/{ACC}/access/policies")
        print("reusable policies ok:", p.get("success"))
        for x in p.get("result") or []: print(" pol", x.get("id"), x.get("name"), x.get("decision"), len(json.dumps(x.get("include"))))
        idp = call("GET", f"/accounts/{ACC}/access/identity_providers")
        for x in idp.get("result") or []: print(" idp", x.get("id"), x.get("name"), x.get("type"))
