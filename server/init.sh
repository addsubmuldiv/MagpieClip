#!/bin/sh
# 在 NAS 上生成仅供本库使用的证书。签发后不保留 CA 私钥。
set -eu
umask 077
test "$#" = 2 || { echo "Usage: sh server/init.sh <data-dir> <LAN-IPv4>"; exit 1; }
case "$2" in *[!0-9.]*|"") exit 1;; esac
mkdir -p "$1"
cd "$1"
test ! -e private || { echo "Already initialized"; exit 1; }
mkdir private library
cd private
trap 'rm -f ca.key csr ext' EXIT
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 -subj /CN=MagpieClip-CA -keyout ca.key -out ca.crt -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=MagpieClip -keyout server.key -out csr
printf 'subjectAltName=IP:%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n' "$2" > ext
openssl x509 -req -days 730 -in csr -CA ca.crt -CAkey ca.key -CAcreateserial -extfile ext -out server.crt
printf '{"address":"https://%s:%s/library/","name":"MagpieClip"}\n' "$2" "$(printf '%d' "${PORT_TCP:-17643}")" > info.json
