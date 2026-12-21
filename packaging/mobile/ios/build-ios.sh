#!/usr/bin/env bash
# Builds the iOS/iPadOS app. Run on a Mac with Xcode 16 or newer. NOT run in the RC2 or RC3 delivery (no Mac was available).
# Usage: TEAM_ID=XXXXXXXXXX ./ios/build-ios.sh (from packaging/mobile) simulator|archive
set -euo pipefail
cd "$(dirname "$0")/.."   # packaging/mobile
# Node 24 or newer is required by the Capacitor CLI.
npm ci
npm run sync            # builds www from apps/web/dist and runs `cap sync ios`
cd ios/App
case "${1:-simulator}" in
  simulator)
    xcodebuild -project App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator \
      -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build ;;
  archive)
    : "${TEAM_ID:?set TEAM_ID to your Apple Developer team}"
    xcodebuild -project App.xcodeproj -scheme App -configuration Release -archivePath build/Building360.xcarchive \
      DEVELOPMENT_TEAM="$TEAM_ID" archive
    echo "Next: copy ../ExportOptions.plist.example to ../ExportOptions.plist, set teamID, then:"
    echo "xcodebuild -exportArchive -archivePath build/Building360.xcarchive -exportOptionsPlist ../ExportOptions.plist -exportPath build/export" ;;
esac
