# NEMU. と、その子プロセス（WebView2・頭脳の CLI など）のメモリと CPU を、決まった間隔で読む。読むだけで、何も止めない・変えない。
# 使い方： powershell -NoProfile -File tools\call-bench\sample.ps1 -RootPid <nemu.exe の PID> -Seconds 60 -Out result.csv
param(
  [Parameter(Mandatory = $true)][int]$RootPid,
  [int]$Seconds = 60,
  [int]$IntervalSec = 2,
  [string]$Out = ""
)
$cores = [Environment]::ProcessorCount
$prev = @{}
$rows = [System.Collections.ArrayList]::new()
[void]$rows.Add("t,name,count,private_mb,working_mb,cpu_pct_of_one_core")
if ($Out) { $rows | Set-Content -Encoding utf8 $Out }
$written = $rows.Count
$start = Get-Date
$prevAt = $start
while (((Get-Date) - $start).TotalSeconds -lt $Seconds) {
  Start-Sleep -Seconds $IntervalSec
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, WorkingSetSize, PrivatePageCount, KernelModeTime, UserModeTime, CreationDate
  $byParent = @{}
  $byId = @{}
  foreach ($p in $all) {
    $byId[[int]$p.ProcessId] = $p
    $k = [int]$p.ParentProcessId
    if (-not $byParent.ContainsKey($k)) { $byParent[$k] = [System.Collections.ArrayList]::new() }
    [void]$byParent[$k].Add($p)
  }
  if (-not $byId.ContainsKey($RootPid)) { break }
  # 親が先に終わって PID が使い回されたものを拾わないよう、子は親より後に作られたものだけをたどる
  $tree = [System.Collections.ArrayList]::new()
  $queue = [System.Collections.Queue]::new()
  $queue.Enqueue($byId[$RootPid])
  while ($queue.Count) {
    $p = $queue.Dequeue()
    [void]$tree.Add($p)
    $kids = $byParent[[int]$p.ProcessId]
    if ($kids) { foreach ($c in $kids) { if ($c.CreationDate -ge $p.CreationDate -and $c.ProcessId -ne $p.ProcessId) { $queue.Enqueue($c) } } }
  }
  $now = Get-Date
  $dt = ($now - $prevAt).TotalSeconds
  $prevAt = $now
  $t = [int]($now - $start).TotalSeconds
  $next = @{}
  $groups = @{}
  foreach ($p in $tree) {
    $cpu = ([double]$p.KernelModeTime + [double]$p.UserModeTime) / 1e7
    $id = [int]$p.ProcessId
    $next[$id] = $cpu
    $used = 0.0
    if ($prev.ContainsKey($id)) { $used = [math]::Max(0, $cpu - $prev[$id]) }
    $name = $p.Name.ToLower()
    if (-not $groups.ContainsKey($name)) { $groups[$name] = @(0, 0.0, 0.0, 0.0) }
    $g = $groups[$name]
    $g[0] += 1
    $g[1] += [double]$p.PrivatePageCount / 1MB
    $g[2] += [double]$p.WorkingSetSize / 1MB
    $g[3] += 100 * $used / $dt
    $groups[$name] = $g
  }
  $prev = $next
  $total = @(0, 0.0, 0.0, 0.0)
  foreach ($name in ($groups.Keys | Sort-Object)) {
    $g = $groups[$name]
    for ($i = 0; $i -lt 4; $i++) { $total[$i] += $g[$i] }
    [void]$rows.Add(("{0},{1},{2},{3:F0},{4:F0},{5:F1}" -f $t, $name, $g[0], $g[1], $g[2], $g[3]))
  }
  [void]$rows.Add(("{0},TOTAL,{1},{2:F0},{3:F0},{4:F1}" -f $t, $total[0], $total[1], $total[2], $total[3]))
  # 途中で止められても残るよう、1 回ごとに書き足す
  if ($Out) { $rows.GetRange($written, $rows.Count - $written) | Add-Content -Encoding utf8 $Out; $written = $rows.Count }
}
if (-not $Out) { $rows }
"cores=$cores"
