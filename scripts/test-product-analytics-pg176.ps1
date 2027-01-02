param(
    [Parameter(Mandatory)] [string] $Psql,
    [Parameter(Mandatory)] [int] $Port,
    [string] $TlsCa
)
$ErrorActionPreference = 'Stop'
$db = 'analytics_test_' + [guid]::NewGuid().ToString('N')
$connection = @('-X', '-h', '127.0.0.1', '-p', $Port, '-U', 'postgres', '-v', 'ON_ERROR_STOP=1')
$version = & $Psql @connection -d postgres -qAt -c 'show server_version_num'
if ($LASTEXITCODE -or $version -ne '170006') { throw "Expected PostgreSQL 17.6, got server_version_num=$version" }
& $Psql @connection -d postgres -q -c "create database $db"
if ($LASTEXITCODE) { throw 'Disposable database creation failed' }
Write-Output "Testing disposable database $db."

function Invoke-LocalSql([string] $SqlFile) {
    & $Psql @connection -d $db -q -f $SqlFile
    if ($LASTEXITCODE) { throw "Failed: $SqlFile" }
}

Invoke-LocalSql (Join-Path $PSScriptRoot product-analytics-local-bootstrap.sql)
$repo = Split-Path -Parent $PSScriptRoot
foreach ($migration in (Get-ChildItem (Join-Path $repo 'supabase/migrations') -Filter '*.sql' | Sort-Object Name)) {
    if ($migration.Name -eq '20270101000000_product_analytics.sql') { break }
    Invoke-LocalSql $migration.FullName
}
Invoke-LocalSql (Join-Path $PSScriptRoot test-product-analytics-legacy.sql)
Invoke-LocalSql (Join-Path $PSScriptRoot test-product-analytics-permissions.sql)
$audit = Join-Path $PSScriptRoot audit-product-analytics-login.sql
function Read-LoginAudit {
    $result = & $Psql @connection -d $db -qAt -f $audit
    if ($LASTEXITCODE) { throw 'Effective privilege audit failed to run' }
    return $result | ConvertFrom-Json -AsHashtable
}
$initial = Read-LoginAudit
if ($initial.ready -or -not $initial.can_create_temp -or -not $initial.definer_row_trigger) {
    throw 'Expected the defaults to block provisioning because of PUBLIC TEMP and a SECURITY DEFINER row trigger'
}
foreach ($trigger in @('handle_new_user()', 'set_updated_at()', 'rls_auto_enable()')) {
    if ($trigger -notin @($initial.trigger_execute_grants.routine)) { throw "Missing PUBLIC trigger grant: $trigger" }
}
Invoke-LocalSql (Join-Path $PSScriptRoot test-handle-new-user-permission.sql)
$restricted = Read-LoginAudit
if (-not $restricted.ready -or $restricted.login_enabled -or -not $restricted.can_create_temp -or
    $restricted.definer_row_trigger -or $restricted.trigger_execute_grants.Count -ne 2) {
    throw ("Unexpected capability in restricted fixture: " + ($restricted | ConvertTo-Json -Compress -Depth 7))
}
Write-Output 'Exact Auth function ACL and rollback verified. Ingest audit passes with PUBLIC TEMP and public-schema USAGE unchanged.'
if ($TlsCa) {
    & (Join-Path $repo 'node_modules/.bin/tsx.cmd') (Join-Path $repo 'scripts/test-product-analytics-transport.ts') $Port $db $TlsCa
    if ($LASTEXITCODE) { throw 'Local TLS and scoped-login check failed' }
}
Invoke-LocalSql (Join-Path $PSScriptRoot test-product-analytics.sql)
Invoke-LocalSql (Join-Path $PSScriptRoot seed-product-analytics-report.sql)
& (Join-Path $PSScriptRoot test-product-analytics-report.ps1) -Psql $Psql -Port $Port -Database $db
Invoke-LocalSql (Join-Path $repo 'supabase/rollback/20270101000000_product_analytics.sql')
Write-Output "PostgreSQL 17.6 compatibility, legacy coexistence, apply/rollback/reapply and reporting verified in $db."
