#!/usr/bin/env python3
"""beforeShellExecution: TestFlight / ASC / APK / 설치본 빌드·업로드 차단.

사용자가「배포해」라고 명시한 뒤에만 허용.
임시 우회: CURSOR_ALLOW_DEPLOY=1
"""
import json
import os
import re
import sys

# live-interpret 실제 배포 경로:
# - npm run pack:mac / dist:mac / dist:mas / dist:win
# - scripts/pack-mac.js, scripts/pack-mas.js, scripts/ios-testflight-upload.sh
# - electron-builder, xcrun altool, notarytool, xcodebuild archive/export
DENY_RE = re.compile(
    r"""(?ix)
    \bnpm\s+run\s+(?:pack:mac|dist:mac|dist:mas|dist:win)\b
    | \bscripts/(?:pack-mac|pack-mas|ios-testflight-upload)
    | \bnode\s+[^\n]*scripts/(?:pack-mac|pack-mas)\.js
    | \bios-testflight-upload\.sh\b
    | \belectron-builder\b
    | \bxcrun\s+altool\b
    | \baltool\s+[^\n]*--upload-app
    | \bnotarytool\s+submit\b
    | \btransporter\b
    | \bfastlane\s+(?:beta|release|upload|deliver|pilot|supply)\b
    | \bassembleRelease\b
    | \bbundleRelease\b
    | \bbundletool\b
    | \bproductbuild\b
    | \bxcodebuild\s+[^\n]*\barchive\b
    | \bxcodebuild\s+[^\n]*-exportArchive
    | \bgh\s+release\s+create\b
    """
)

ALLOW_ENV = "CURSOR_ALLOW_DEPLOY"
DENY_MSG = "사용자 배포 승인 필요"


def main() -> None:
    try:
        data = json.load(sys.stdin)
    except Exception:
        data = {}
    cmd = data.get("command") or data.get("command_line") or ""
    if os.environ.get(ALLOW_ENV) in ("1", "true", "YES", "yes"):
        print(json.dumps({"permission": "allow"}))
        return
    if DENY_RE.search(cmd):
        print(
            json.dumps(
                {
                    "permission": "deny",
                    "user_message": DENY_MSG,
                    "agent_message": (
                        DENY_MSG
                        + " — 「배포해」라고 명시한 뒤에만 "
                        "TestFlight/ASC/APK·설치본 빌드·업로드를 실행하세요."
                    ),
                },
                ensure_ascii=False,
            )
        )
        return
    print(json.dumps({"permission": "allow"}))


if __name__ == "__main__":
    main()
