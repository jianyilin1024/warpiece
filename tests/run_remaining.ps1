# 运行剩余比赛 (4-10)
$cwd = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$resultsDir = Join-Path $PSScriptRoot "results"
if (-not (Test-Path $resultsDir)) { New-Item -ItemType Directory -Path $resultsDir -Force | Out-Null }
$logFile = Join-Path $resultsDir "remaining_matches.log"
"[$(Get-Date -Format 'HH:mm:ss')] START remaining matches" | Out-File $logFile -Encoding utf8

for ($i = 4; $i -le 10; $i++) {
    "[$(Get-Date -Format 'HH:mm:ss')] Running match $i..." | Out-File $logFile -Append -Encoding utf8
    $resultFile = Join-Path $resultsDir "match_$i.json"
    if (Test-Path $resultFile) { Remove-Item $resultFile -Force }

    # 使用 & 直接运行并等待
    $startTime = Get-Date
    $proc = Start-Process -FilePath "python" -ArgumentList "-u",(Join-Path $PSScriptRoot "run_single_match.py"),"$i","20" `
        -WorkingDirectory $cwd -WindowStyle Hidden -Wait -PassThru
    $elapsed = (Get-Date) - $startTime

    "[$(Get-Date -Format 'HH:mm:ss')] Match $i exited code=$($proc.ExitCode) elapsed=$($elapsed.TotalSeconds)s" | Out-File $logFile -Append -Encoding utf8

    if (Test-Path $resultFile) {
        $content = Get-Content $resultFile -Raw -Encoding utf8
        "[$(Get-Date -Format 'HH:mm:ss')] Match $i OK: $content" | Out-File $logFile -Append -Encoding utf8
    } else {
        "[$(Get-Date -Format 'HH:mm:ss')] Match $i FAILED - no result file" | Out-File $logFile -Append -Encoding utf8
    }
}
"[$(Get-Date -Format 'HH:mm:ss')] ALL DONE" | Out-File $logFile -Append -Encoding utf8
