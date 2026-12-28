Push-Location $PSScriptRoot
try {
    python server.py
}
finally {
    Pop-Location
}