#!/bin/sh
# Makes an own CA and a server certificate signed by it. Usage: scripts/make-certs.sh <out-dir> <host-or-ip> [<host-or-ip> ...]
# CA: basicConstraints CA:TRUE (critical, pathlen 0), keyUsage keyCertSign,cRLSign (critical), SKI. Server: CA:FALSE, keyUsage digitalSignature,keyEncipherment (critical),
# extendedKeyUsage serverAuth, SAN, SKI, AKI. Strict X.509 clients (Python 3.13+) accept the chain.
# ca.crt goes to the device (it pins it); server.crt and server.key stay on the gateway host. ca.key must be moved off the gateway host. Nothing here is committed.
set -eu
out="${1:?out dir}"; shift
[ "$#" -ge 1 ] || { echo "give at least one host name or IP for the certificate" >&2; exit 2; }
mkdir -p "$out"; cd "$out"; umask 077
san=""
for h in "$@"; do
  case "$h" in *[!0-9.]*) kind=DNS ;; *) kind=IP ;; esac
  san="${san:+$san,}$kind:$h"
done
printf 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always\n' > ca-ext.cnf
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout ca.key -out ca.csr -subj "/CN=OR Box Knob CA"
openssl x509 -req -in ca.csr -signkey ca.key -out ca.crt -days 3650 -extfile ca-ext.cnf
openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout server.key -out server.csr -subj "/CN=knob-gateway"
printf 'subjectAltName=%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n' "$san" > ext.cnf
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt -days 825 -extfile ext.cnf
rm -f ca.csr ca-ext.cnf server.csr ext.cnf ca.srl
echo "made ca.crt, ca.key, server.crt, server.key in $out"
