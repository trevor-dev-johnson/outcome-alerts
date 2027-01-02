#requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $PoolerHost,
    [string] $CaPath,
    [switch] $VerifyOnly
)

$ErrorActionPreference = 'Stop'
if ($env:COMPUTERNAME -ne 'BLD' -or [Console]::IsInputRedirected) {
    throw 'Run this in an interactive PowerShell terminal on BLD.'
}
$node = (Get-Command node.exe -CommandType Application).Source
$vercel = (Get-Command vercel.cmd -CommandType Application).Source
$vercelScript = Join-Path (Split-Path $vercel) 'node_modules/vercel/dist/vc.js'
if (-not (Test-Path -LiteralPath $vercelScript -PathType Leaf)) {
    throw 'The expected local Vercel CLI entry point is missing.'
}

$arguments = @((Join-Path $PSScriptRoot 'provision-product-analytics.mjs'), $PoolerHost, $vercelScript)
if ($CaPath) { $arguments += @('--ca', (Resolve-Path -LiteralPath $CaPath).Path) }
if ($VerifyOnly) { $arguments += '--verify-only' }
& $node @arguments --check-input
if ($LASTEXITCODE -ne 0) { throw 'Provisioning preflight failed before requesting a password.' }

$password = Read-Host 'Supabase production postgres operator password (hidden)' -AsSecureString
$process = [Diagnostics.Process]::new()
$buffer = [IntPtr]::Zero
try {
    $start = $process.StartInfo
    $start.FileName = $node
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
    foreach ($argument in $arguments) { $start.ArgumentList.Add($argument) }
    $null = $process.Start()
    $buffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($password)
    $process.StandardInput.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($buffer))
    $process.StandardInput.Close()
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw 'Provisioning stopped. See the sanitized outcome above.' }
} finally {
    if ($buffer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($buffer) }
    $password.Dispose()
    $process.Dispose()
}
