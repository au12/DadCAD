#!/bin/bash
# The parts with no screen, compiled and tried on Linux: addresses, the record, kept parts, and the server's side against the
# repository's real server. Needs Swift (swiftc on the PATH) and Node.
set -euo pipefail
cd "$(dirname "$0")/.."; out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
S=DadCAD/Sources; swiftc -swift-version 5 -o "$out/check" $S/Address.swift $S/Trace.swift $S/Parts.swift $S/Restarts.swift $S/Server.swift DadCADTests/Core.swift tools/main.swift
"$out/check"
