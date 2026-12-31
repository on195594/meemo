#!/usr/bin/env bash

set -Eeuo pipefail

for command in docker curl python3; do
    command -v "$command" >/dev/null || {
        echo "Missing required command: $command" >&2
        exit 1
    }
done
docker info >/dev/null
work="$(mktemp -d "${TMPDIR:-/tmp}/meemo-verify.XXXXXXXX")"
project="meemo-verify-$(python3 -c 'import uuid; print(uuid.uuid4().hex)')"
port="${MEEMO_VERIFY_PORT:-}"
[[ -z "$port" || "$port" =~ ^[0-9]{1,5}$ ]] || exit 2
compose=(docker compose --env-file /dev/null --project-name "$project" -f docker-compose.yml -f "$work/override.yml")

# Never tag the normal development image or expose the disposable registration endpoint publicly.
printf '%s\n' 'services:' '  meemo:' "    image: $project:smoke" '    ports: !override' \
    "      - \"127.0.0.1:$port:3000\"" > "$work/override.yml"
export SESSION_SECRET='ci-only-session-secret-at-least-32-characters'
export REGISTRATION_MODE=open APP_ORIGIN=http://localhost:3000 MEEMO_PORT=3000
cleanup() {
    "${compose[@]}" down --volumes >/dev/null
    docker image rm "$project:smoke" >/dev/null 2>&1 || true
    rm -rf "$work"
}
trap cleanup EXIT

"${compose[@]}" up --build --detach --wait --wait-timeout 120
base="http://$("${compose[@]}" port meemo 3000)"
"${compose[@]}" exec -T meemo node --input-type=module -e '
    import assert from "node:assert/strict";
    import { NOTE_COLORS } from "./shared/note-colors.ts";
    import { startServer } from "./app.ts";
    assert.equal(NOTE_COLORS.length, 12);
    assert.equal(typeof startServer, "function");
    console.log("Runtime:", process.version);
'
"${compose[@]}" exec -T mongodb mongosh --quiet meemo --eval \
    'quit(db.getName() === "meemo" ? 0 : 2)'

curl --fail --silent --show-error \
    -H 'Content-Type: application/json' \
    -d '{"username":"ci-user","password":"ci-password","email":"ci@example.invalid","displayName":"CI User"}' \
    "$base/api/register" >/dev/null
curl --fail --silent --show-error -c "$work/cookies" \
    -H 'Content-Type: application/json' \
    -d '{"username":"ci-user","password":"ci-password"}' \
    "$base/api/login" >/dev/null

profile=$(curl --fail --silent --show-error -b "$work/cookies" "$base/api/profile")
user_id=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["user"]["id"])' <<<"$profile")

printf 'release smoke attachment\n' > "$work/attachment.txt"
attachment=$(curl --fail --silent --show-error -b "$work/cookies" \
    -F "file=@$work/attachment.txt" "$base/api/files")
attachment_id=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["identifier"])' <<<"$attachment")

create_body=$(python3 -c 'import json,sys; print(json.dumps({"content":"RC smoke note #release","color":"storm","attachments":[json.load(sys.stdin)]}))' <<<"$attachment")
thing=$(curl --fail --silent --show-error -b "$work/cookies" \
    -H 'Content-Type: application/json' -d "$create_body" "$base/api/things")
thing_id=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["thing"]["_id"])' <<<"$thing")
thing_revision=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["thing"]["revision"])' <<<"$thing")

curl --fail --silent --show-error -b "$work/cookies" "$base/api/things" >/dev/null
updated_thing=$(curl --fail --silent --show-error -b "$work/cookies" \
    -X PUT -H 'Content-Type: application/json' \
    -d "$(python3 -c 'import json,sys; print(json.dumps({"content":"RC smoke note updated #release","attachments":[json.load(sys.stdin)],"expectedRevision":int(sys.argv[1]),"public":True,"shared":True}))' "$thing_revision" <<<"$attachment")" \
    "$base/api/things/$thing_id")
thing_revision=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["thing"]["revision"])' <<<"$updated_thing")
curl --fail --silent --show-error "$base/api/public/$user_id/things/$thing_id" >/dev/null
curl --fail --silent --show-error "$base/public/$user_id" >/dev/null
curl --fail --silent --show-error "$base/api/files/$user_id/$thing_id/$attachment_id" >/dev/null

curl --fail --silent --show-error -b "$work/cookies" \
    "$base/api/export" -o "$work/export.tar"
test -s "$work/export.tar"

curl --fail --silent --show-error -b "$work/cookies" \
    -X DELETE -H 'Content-Type: application/json' \
    -d "{\"expectedRevision\":$thing_revision}" \
    "$base/api/things/$thing_id" >/dev/null

curl --fail --silent --show-error \
    -H 'Content-Type: application/json' \
    -d '{"username":"ci-import","password":"ci-password","email":"ci-import@example.invalid","displayName":"CI Import"}' \
    "$base/api/register" >/dev/null
curl --fail --silent --show-error -c "$work/import-cookies" \
    -H 'Content-Type: application/json' \
    -d '{"username":"ci-import","password":"ci-password"}' \
    "$base/api/login" >/dev/null
curl --fail --silent --show-error -b "$work/import-cookies" \
    -F "file=@$work/export.tar" "$base/api/import" >/dev/null
imported=$(curl --fail --silent --show-error -b "$work/import-cookies" "$base/api/things")
python3 -c 'import json,sys; assert any("RC smoke note updated" in x["content"] and x["color"] == "storm" and x["attachments"] for x in json.load(sys.stdin)["things"])' <<<"$imported"

echo "Integration verification passed for Compose project $project at $base."
