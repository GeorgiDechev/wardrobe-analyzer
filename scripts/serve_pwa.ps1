<#
.SYNOPSIS
    Starts a local offline HTTP server for testing the Wardrobe Analyzer PWA on 127.0.0.1:8080.
.DESCRIPTION
    Serves the `pwa/` directory over HTTP with explicit MIME types required for ES Modules,
    Web App Manifest, WebP images, and inline/standalone SVG icons.
#>
[CmdletBinding()]
param(
    [string]$BindAddress = "127.0.0.1",

    [ValidateRange(1, 65535)]
    [int]$Port = 8080
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$env:PYTHONUTF8 = "1"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$PwaDir = Join-Path $RepoRoot "pwa"
if (-not (Test-Path $PwaDir -PathType Container)) {
    throw "PWA directory not found: $PwaDir"
}

Push-Location $RepoRoot
try {
    $VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
    $PythonExe = if (Test-Path $VenvPython) { $VenvPython } else { "python" }

    $ServerCode = @'
import errno
import functools
import http.server
import socket
import sys


class ExclusiveThreadingHTTPServer(http.server.ThreadingHTTPServer):
    """Multi-threaded local HTTP server with fail-closed exclusive port binding on Windows."""

    allow_reuse_address = False
    daemon_threads = True

    def server_bind(self) -> None:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class PwaHttpRequestHandler(http.server.SimpleHTTPRequestHandler):
    """Static file handler with explicit MIME types and idle preconnect timeout."""

    timeout = 15.0
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".mjs": "application/javascript; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
        ".css": "text/css; charset=utf-8",
        ".html": "text/html; charset=utf-8",
    }

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


bind_addr = sys.argv[2]
port = int(sys.argv[3])
directory = sys.argv[4]

handler = functools.partial(PwaHttpRequestHandler, directory=directory)
try:
    httpd = ExclusiveThreadingHTTPServer((bind_addr, port), handler)
except OSError as exc:
    in_use_codes = {errno.EADDRINUSE, 10048, 10013}
    if exc.errno in in_use_codes or getattr(exc, "winerror", None) in in_use_codes:
        print(
            f"[wardrobe-analyzer] ERROR: Port {port} on {bind_addr} is already in use "
            f"(fail-closed). Stop the existing process or pass -Port <other_port>.",
            file=sys.stderr,
            flush=True,
        )
    else:
        print(
            f"[wardrobe-analyzer] ERROR: Failed to bind {bind_addr}:{port} ({exc}).",
            file=sys.stderr,
            flush=True,
        )
    sys.exit(1)

with httpd:
    print(
        f"[wardrobe-analyzer] Serving PWA from {directory} at http://{bind_addr}:{port}",
        flush=True,
    )
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[wardrobe-analyzer] Local PWA server stopped.", flush=True)
'@

    Write-Host "[wardrobe-analyzer] Starting local PWA server at http://${BindAddress}:${Port}" -ForegroundColor Cyan
    $EncodedServerCode = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($ServerCode))
    & $PythonExe -c "import base64, sys; exec(base64.b64decode(sys.argv[1]).decode('utf-8'))" $EncodedServerCode $BindAddress $Port $PwaDir
    if ($LASTEXITCODE -ne 0) {
        throw "Local PWA server exited with code $LASTEXITCODE."
    }
}
finally {
    Pop-Location
}
