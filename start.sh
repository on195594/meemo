#!/bin/sh

set -eu

mkdir -p "${ATTACHMENT_DIR}"

echo "=> Start emo"
exec node /app/code/app.ts
