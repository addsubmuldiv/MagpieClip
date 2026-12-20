#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
icons=Generated/Assets.xcassets/AppIcon.appiconset
mkdir -p "$icons"
cp ../../src-tauri/icons/ios/AppIcon-512@2x.png "$icons/icon.png"
cat > "$icons/Contents.json" <<'JSON'
{"images":[{"idiom":"universal","platform":"ios","size":"1024x1024","filename":"icon.png"}],"info":{"version":1,"author":"xcode"}}
JSON
xcodegen generate
