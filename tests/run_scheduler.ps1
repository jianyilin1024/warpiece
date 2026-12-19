# 分段调度器：反复调用 run_chunk.py 直到对局结束
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $scriptDir
$resultsDir = Join-Path $scriptDir "results"
$logFile = Join-Path $resultsDir "full_match.log"

# 清空旧日志和检查点（全新开始）
Remove-Item (Join-Path $resultsDir "full_match_checkpoint.pkl") -ErrorAction SilentlyContinue
Remove-Item (Join-Path $resultsDir "full_match_result.json") -ErrorAction SilentlyContinue
"" | Out-File $logFile -Encoding utf8

$chunkScript = Join-Path $scriptDir "run_chunk.py"
$stdoutFile = Join-Path $resultsDir "chunk_stdout.txt"
$stderrFile = Join-Path $resultsDir "chunk_stderr.txt"

$maxIterations = 500
$finished = $false

for ($i = 1; $i -le $maxIterations -and -not $finished; $i++) {
    $startTime = Get-Date
    "[$(Get-Date -Format 'HH:mm:ss')] === Chunk $i ===" | Out-File $logFile -Append -Encoding utf8

    $proc = Start-Process -FilePath "python" `
        -ArgumentList "-u","`"$chunkScript`"","10" `
        -WorkingDirectory $root `
        -WindowStyle Hidden -Wait -PassThru `
        -RedirectStandardOutput $stdoutFile `
        -RedirectStandardError $stderrFile

    $elapsed = ((Get-Date) - $startTime).TotalSeconds
    "[$(Get-Date -Format 'HH:mm:ss')] === Chunk $i done exit=$($proc.ExitCode) ${elapsed}s ===" | Out-File $logFile -Append -Encoding utf8

    # 输出 stdout 到日志
    if (Test-Path $stdoutFile) {
        $outContent = Get-Content $stdoutFile -Raw -ErrorAction SilentlyContinue
        if ($outContent -and $outContent.Trim().Length -gt 0) {
            $outContent | Out-File $logFile -Append -Encoding utf8
        }
    }

    # 检查是否完成
    $resultFile = Join-Path $resultsDir "full_match_result.json"
    if (Test-Path $resultFile) {
        "[$(Get-Date -Format 'HH:mm:ss')] *** MATCH FINISHED ***" | Out-File $logFile -Append -Encoding utf8
        $finished = $true
    }

    # 检查错误
    if (Test-Path $stderrFile) {
        $errContent = Get-Content $stderrFile -Raw -ErrorAction SilentlyContinue
        if ($errContent -and $errContent.Trim().Length -gt 0) {
            "[STDERR]: $errContent" | Out-File $logFile -Append -Encoding utf8
            # 如果有错误，停止
            if ($errContent -match "Error|Traceback|Exception") {
                "[$(Get-Date -Format 'HH:mm:ss')] ERROR DETECTED, STOPPING" | Out-File $logFile -Append -Encoding utf8
                break
            }
        }
    }
}

if (!$finished) {
    "[$(Get-Date -Format 'HH:mm:ss')] Max iterations reached" | Out-File $logFile -Append -Encoding utf8
}
