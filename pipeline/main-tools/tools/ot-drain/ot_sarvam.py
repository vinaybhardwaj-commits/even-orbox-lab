"""Sarvam synchronous speech-to-text through the Even AWS gateway (same route, auth and multipart shape as eta-lab
kit/reb/sarvam_lane.py Gateway.call_form and sarvam_sync_smoke.py). The service-account key file is read from disk
(SARVAM_SA_KEY_FILE, default ~/.secrets/sarvam-sa.json) and is never printed or logged. `requests` and `google-auth` are
imported lazily, so the sender's dry path and the unit tests need neither. One call = one attempt: retries live in ot_send.
"""
import datetime as dt
import hashlib
import hmac
import json
import os
import re
import time
import urllib.parse

BASE = "https://mdpaqsb1m8.execute-api.ap-south-1.amazonaws.com/clinical-infra"
AUDIENCE = "588427270277"
ROLE_ARN = "arn:aws:iam::782595373278:role/GCPBedrockRole"
REGION, SERVICE = "ap-south-1", "execute-api"
PATH = "/speech-to-text"
STT_MODEL = "saaras:v4"
SA_FILE_DEFAULT = "~/.secrets/sarvam-sa.json"


def _hm(key, msg):
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


def sigv4_headers(method, url, body, creds, now=None, region=REGION, service=SERVICE):
    u = urllib.parse.urlsplit(url)
    t = now or dt.datetime.now(dt.timezone.utc)
    amz, day = t.strftime("%Y%m%dT%H%M%SZ"), t.strftime("%Y%m%d")
    ph = hashlib.sha256(body).hexdigest()
    h = {"host": u.netloc, "x-amz-date": amz, "x-amz-content-sha256": ph}
    if creds.get("token"):
        h["x-amz-security-token"] = creds["token"]
    names = sorted(h)
    canon = "\n".join([method, urllib.parse.quote(u.path, safe="/-_.~"),
                       "&".join("%s=%s" % (urllib.parse.quote(k, safe="-_.~"), urllib.parse.quote(v, safe="-_.~"))
                                for k, v in sorted(urllib.parse.parse_qsl(u.query, keep_blank_values=True))),
                       "".join("%s:%s\n" % (k, h[k].strip()) for k in names), ";".join(names), ph])
    scope = "%s/%s/%s/aws4_request" % (day, region, service)
    sts = "\n".join(["AWS4-HMAC-SHA256", amz, scope, hashlib.sha256(canon.encode()).hexdigest()])
    k = _hm(_hm(_hm(_hm(("AWS4" + creds["secret"]).encode(), day), region), service), "aws4_request")
    sig = hmac.new(k, sts.encode(), hashlib.sha256).hexdigest()
    h["Authorization"] = "AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s" % (
        creds["key"], scope, ";".join(names), sig)
    h.pop("host")
    return h


def multipart(fields, file_field, filename, data, content_type):
    boundary = "ot" + hashlib.sha256(data[:4096] + str(time.time()).encode()).hexdigest()[:24]
    parts = ['--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (boundary, k, v) for k, v in fields.items()]
    body = "".join(parts).encode() + (
        '--%s\r\nContent-Disposition: form-data; name="%s"; filename="%s"\r\nContent-Type: %s\r\n\r\n'
        % (boundary, file_field, filename, content_type)).encode() + data + b"\r\n" + ("--%s--\r\n" % boundary).encode()
    return body, boundary


class Gateway:
    """post_stt(wav_bytes, model, mode) -> (http_status, parsed_json_or_None, error_snippet_or_None).
    Network failures (timeout, connection) propagate as OSError subclasses (requests exceptions are IOError)."""

    def __init__(self, sa_file=None, timeout=60):
        import requests
        self.rq = requests
        self.sa_file = os.path.expanduser(sa_file or os.environ.get("SARVAM_SA_KEY_FILE", SA_FILE_DEFAULT))
        self.timeout = timeout
        self._creds, self._exp = None, 0

    def _mint(self):
        from google.auth import impersonated_credentials
        from google.auth.transport.requests import Request
        from google.oauth2 import service_account
        scopes = ["https://www.googleapis.com/auth/cloud-platform"]
        src = service_account.Credentials.from_service_account_file(self.sa_file, scopes=scopes)
        tgt = impersonated_credentials.Credentials(source_credentials=src, target_principal=src.service_account_email,
                                                   target_scopes=scopes)
        idc = impersonated_credentials.IDTokenCredentials(tgt, target_audience=AUDIENCE, include_email=True)
        idc.refresh(Request())
        r = self.rq.post("https://sts.ap-south-1.amazonaws.com/", timeout=30, headers={"accept": "application/json"},
                         data={"Action": "AssumeRoleWithWebIdentity", "Version": "2011-06-15", "RoleArn": ROLE_ARN,
                               "RoleSessionName": "ot-drain-sarvam", "WebIdentityToken": idc.token,
                               "DurationSeconds": "3600"})
        if r.status_code != 200:
            raise ConnectionError("sts failed http %s" % r.status_code)  # OSError subclass: retried like a connection error
        c = r.json()["AssumeRoleWithWebIdentityResponse"]["AssumeRoleWithWebIdentityResult"]["Credentials"]
        self._creds = {"key": c["AccessKeyId"], "secret": c["SecretAccessKey"], "token": c["SessionToken"]}
        self._exp = time.time() + 3000

    def creds(self):
        if time.time() > self._exp:
            self._mint()
        return self._creds

    def post_stt(self, wav, model, mode, extra_fields=None):
        fields = {"model": model, "mode": mode}
        fields.update(extra_fields or {})
        body, boundary = multipart(fields, "file", "block.wav", wav, "audio/wav")
        url = BASE + PATH
        h = sigv4_headers("POST", url, body, self.creds())
        h["content-type"] = "multipart/form-data; boundary=" + boundary
        r = self.rq.request("POST", url, data=body, headers=h, timeout=self.timeout)
        if r.status_code >= 300:
            msg = re.sub(r"https?://\S+", "<url>", (r.text or "")[:300]).replace("\n", " ")[:100]
            return r.status_code, None, msg  # error bodies carry no transcript; 2xx bodies are never snippeted
        try:
            return r.status_code, r.json(), None
        except ValueError:
            return r.status_code, None, "bad_json"
