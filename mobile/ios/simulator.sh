#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
bash project.sh
device=${IOS_SIMULATOR_ID:-$(xcrun simctl list devices available -j | node -e '
const all = Object.values(JSON.parse(require("fs").readFileSync(0)).devices).flat().filter(d=>d.name.startsWith("iPhone"));
console.log((all.find(d=>d.state==="Booted") || all[0])?.udid || "")')}
if [[ -z "$device" ]]; then echo "请在 Xcode 安装 iOS 模拟器"; exit 1; fi
xcrun simctl bootstatus "$device" -b
xcodebuild -project MagpieClip.xcodeproj -scheme MagpieClip -configuration Debug \
  -destination "platform=iOS Simulator,id=$device" -derivedDataPath build -quiet build
xcrun simctl install "$device" build/Build/Products/Debug-iphonesimulator/MagpieClip.app
xcrun simctl launch --terminate-running-process "$device" app.magpieclip.mobile
developer="${DEVELOPER_DIR:-$(xcode-select -p)}"
if [[ -d "$developer/Applications/Simulator.app" ]]; then
  open "$developer/Applications/Simulator.app" --args -CurrentDeviceUDID "$device"
elif [[ -d "$developer/../Applications/DeviceHub.app" ]]; then
  open "$developer/../Applications/DeviceHub.app"
fi
