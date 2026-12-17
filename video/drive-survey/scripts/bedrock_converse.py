#!/usr/bin/env python3
"""One Bedrock Converse call. Reads a JSON request on stdin, writes a JSON reply on stdout.
Request: {"model_id", "region", "profile", "system": str, "max_tokens", "temperature", "content": [{"text"} | {"image_b64","format"}]}
Reply:   {"ok": true, "text", "usage", "stop_reason", "latency_ms"} or {"ok": false, "error_code", "error_message", "http_status"}
The AWS profile does the auth; this file opens no credential file and prints no credential."""
import base64, json, sys, time
import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

req = json.load(sys.stdin)
try:
    sess = boto3.Session(profile_name=req.get("profile") or "bedrock", region_name=req.get("region") or "ap-south-1")
    cli = sess.client("bedrock-runtime", config=Config(read_timeout=600, retries={"max_attempts": 1}))
    blocks = []
    for c in req["content"]:
        if "text" in c:
            blocks.append({"text": c["text"]})
        else:
            blocks.append({"image": {"format": c.get("format", "jpeg"), "source": {"bytes": base64.b64decode(c["image_b64"])}}})
    kw = dict(modelId=req["model_id"], messages=[{"role": "user", "content": blocks}],
              inferenceConfig={"maxTokens": req.get("max_tokens", 4000), "temperature": req.get("temperature", 0.2)})
    if req.get("system"):
        kw["system"] = [{"text": req["system"]}]
    t = time.time()
    r = cli.converse(**kw)
    ms = int((time.time() - t) * 1000)
    out = "".join(b.get("text", "") for b in r["output"]["message"]["content"])
    print(json.dumps({"ok": True, "text": out, "usage": r.get("usage", {}), "stop_reason": r.get("stopReason"), "latency_ms": ms}))
except ClientError as e:
    err = e.response.get("Error", {})
    print(json.dumps({"ok": False, "error_code": err.get("Code"), "error_message": err.get("Message"), "http_status": e.response.get("ResponseMetadata", {}).get("HTTPStatusCode")}))
except BotoCoreError as e:
    print(json.dumps({"ok": False, "error_code": type(e).__name__, "error_message": str(e)[:400], "http_status": None}))
