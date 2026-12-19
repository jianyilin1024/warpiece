# 运行10局对战，每局单独运行Python进程
$cwd = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$resultsDir = Join-Path $PSScriptRoot "results"
if (-not (Test-Path $resultsDir)) { New-Item -ItemType Directory -Path $resultsDir -Force | Out-Null }
$logFile = Join-Path $resultsDir "all_matches.log"
"[$(Get-Date -Format 'HH:mm:ss')] START 10 matches" | Out-File $logFile -Encoding utf8

for ($i = 1; $i -le 10; $i++) {
    "[$(Get-Date -Format 'HH:mm:ss')] Running match $i..." | Out-File $logFile -Append -Encoding utf8
    $resultFile = Join-Path $resultsDir "match_$i.json"
    # 删除旧的结果文件
    if (Test-Path $resultFile) { Remove-Item $resultFile -Force }

    $stdoutFile = Join-Path $resultsDir "match_${i}_stdout.txt"
    $stderrFile = Join-Path $resultsDir "match_${i}_stderr.txt"
    $proc = Start-Process -FilePath "python" -ArgumentList "-u",(Join-Path $PSScriptRoot "run_single_match.py"),"$i","30" `
        -WorkingDirectory $cwd -WindowStyle Hidden -Wait -PassThru `
        -RedirectStandardOutput $stdoutFile -RedirectStandardError $stderrFile

    "[$(Get-Date -Format 'HH:mm:ss')] Match $i exited with code $($proc.ExitCode)" | Out-File $logFile -Append -Encoding utf8

    if (Test-Path $resultFile) {
        $result = Get-Content $resultFile -Raw -Encoding utf8
        "[$(Get-Date -Format 'HH:mm:ss')] Match $i result: $result" | Out-File $logFile -Append -Encoding utf8
    } else {
        "[$(Get-Date -Format 'HH:mm:ss')] Match $i NO RESULT FILE" | Out-File $logFile -Append -Encoding utf8
    }
}

"[$(Get-Date -Format 'HH:mm:ss')] ALL DONE" | Out-File $logFile -Append -Encoding utf8
