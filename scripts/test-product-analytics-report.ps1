param(
    [Parameter(Mandatory)] [string] $Psql,
    [Parameter(Mandatory)] [int] $Port,
    [Parameter(Mandatory)] [string] $Database
)
$ErrorActionPreference = 'Stop'
$report = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot product-analytics-report.sql)
$week = "(date_trunc('week', now())::date - 14)"
$complete = "(date_trunc('week', now()))"
$partial = "(date_trunc('week', now()) - interval '5 days')"

function Read-Report($cutoff) {
    $query = $report.Replace("date '2026-12-21'", $week).Replace("date '2026-12-28'", "($week + 7)")
    if ($cutoff) {
        $query = $query.Replace("now() as as_of, null::timestamptz as covered_from, null::timestamptz as covered_until",
            "$cutoff as as_of, ${week}::timestamptz as covered_from, $cutoff as covered_until")
        $closure = "jsonb_build_array(jsonb_build_object('identity_key', 'hip4:42:' || repeat('a',64), 'closed_at', $week + 6))"
        $query = $query.Replace("null::jsonb as confirmed_closures", "$closure as confirmed_closures")
    }
    $rows = $query | & $Psql -X -qAt -F '|' -h 127.0.0.1 -p $Port -U postgres -d $Database -v ON_ERROR_STOP=1
    if ($LASTEXITCODE) { throw "Report failed with exit code $LASTEXITCODE" }
    $results = @{}
    foreach ($row in $rows) {
        $metric, $name, $json = $row -split '\|', 3
        if ($name -eq 'day_visitors') {
            if (-not $results.ContainsKey($name)) { $results[$name] = @() }
            $results[$name] += ConvertFrom-Json -AsHashtable -InputObject $json
            continue
        }
        $results[$name] = if ($json) { ConvertFrom-Json -AsHashtable -InputObject $json -NoEnumerate } else { $null }
    }
    return $results
}

function Assert-Equal($actual, $expected, $label) {
    if ($actual -ne $expected) { throw "${label}: expected [$expected], received [$actual]" }
}

$result = Read-Report $complete
Assert-Equal $result.Count 17 'All metrics plus account denominators, daily visitors and separate D1 and D7 retention'
Assert-Equal $result.account_denominators.registered_in_week 4 'Registered includes unconfirmed and excludes owner and test'
Assert-Equal $result.account_denominators.confirmed_in_week 3 'Confirmed excludes pending registrations'
Assert-Equal $result.account_denominators.week_registrations_confirmed_as_of 3 'Confirmation of registration cohort'
Assert-Equal $result.day_visitors.Count 7 'A row per UTC day'
Assert-Equal $result.day_visitors[0].distinct_browser_ids 1 'First UTC day excludes owner and test browsers'
Assert-Equal $result.week_visitors.distinct_browser_ids 4 'Distinct browsers, excluding owner and test'
Assert-Equal ($result.traffic_sources | Where-Object source -eq x).browsers 1 'X attribution excluding owner and test'
Assert-Equal $result.visitor_to_signup.eligible_browsers 4 'Eligible browsers'
Assert-Equal $result.visitor_to_signup.rate .5 'Visitor conversion'
Assert-Equal $result.signup_to_telegram.signups 3 'Cohort excludes owner and test'
Assert-Equal $result.signup_to_telegram.observed_connected 2 'Connection retained after disconnect'
Assert-Equal $result.signup_to_first_alert.observed_alerted 2 'Creation retained after deletion'
Assert-Equal $result.telegram_to_first_alert.observed_connected_then_alerted 1 'Alert-before-Telegram excluded from ordered conversion'
Assert-Equal $result.time_to_first_alert.median_seconds 360 'Median of 4 and 8 minutes'
Assert-Equal $result.first_alert_within_five_minutes.observed_within_five_minutes 1 'Five-minute activation'
Assert-Equal $result.d1_retention.observed_returned 2 'D1 return includes a subsequently deleted alert'
Assert-Equal $result.d7_retention.eligible_signups 3 'Mature D7 denominator'
Assert-Equal $result.d7_retention.observed_returned 1 'D7 return includes a subsequently disconnected Telegram link'
Assert-Equal $result.weekly_active_users.authenticated_users 2 'Weekly active'
Assert-Equal $result.weekly_active_users.returning_authenticated_users 2 'Weekly returning active'
Assert-Equal $result.repeat_alert_creation.observed_additional_alerts 2 'Repeat creations'
Assert-Equal ($result.share_interactions | Where-Object method -eq x).selections 1 'Share clicks'
Assert-Equal $result.alert_delivery_success.completion_rate .5 'Delivery claims completion'
Assert-Equal $result.users_with_alerts_on_confirmed_closed_markets.users_with_alerts 1 'Identity-based closures'

$result = Read-Report $partial
Assert-Equal $result.d7_retention.eligible_signups 2 'Late signup omitted from incomplete D7 cohort'
Assert-Equal $result.d7_retention.rate .5 'Partial D7 return rate'
Assert-Equal $result.visitor_to_signup $null 'Visitor conversion follow-up still open'

$result = Read-Report
Assert-Equal $result.week_visitors.distinct_browser_ids $null 'Unobserved legacy traffic'
Assert-Equal $result.d7_retention.observed_returned $null 'Unobserved legacy retention'
Assert-Equal $result.users_with_alerts_on_confirmed_closed_markets $null 'Missing closure evidence'
Write-Output 'Product analytics reporting assertions passed.'
