# 陶仙居 #20 · 导出印刷 PDF 与 PNG
# 用法：右键「使用 PowerShell 运行」，或在 PowerShell 里执行  & .\导出.ps1
# 依赖：本机已装 Chrome（自动查找常见路径）。图片与字体走网络，请保持联网。

$ErrorActionPreference = 'Stop'
$base = Split-Path -Parent $MyInvocation.MyCommand.Path
$src  = Join-Path $base '设计源文件'
$pdf  = Join-Path $base '交付\PDF-印刷'
$png  = Join-Path $base '交付\PNG'

$chrome = @(
  'C:\Program Files\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Google\Chrome\Application\chrome.exe',
  'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
  'C:\Program Files\Microsoft\Edge\Application\msedge.exe'
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

if (-not $chrome) { throw '未找到 Chrome 或 Edge，请先安装浏览器后重试。' }
Write-Host "使用浏览器：$chrome"

# 文件名 → 导出像素倍率（海报/菜单 2 倍，小红书 1 倍）
$jobs = @(
  @{ file='01-海报A-门店主视觉.html'; name='20-海报A-门店主视觉'; w=1611; h=2268; scale=2 },
  @{ file='02-海报B-拌匀再吃.html';   name='20-海报B-拌匀再吃';   w=1611; h=2268; scale=2 },
  @{ file='03-新菜单.html';           name='20-新菜单';           w=1123; h=1587; scale=2 },
  @{ file='04-小红书01-封面.html';    name='20-小红书01-封面';    w=1080; h=1440; scale=1 },
  @{ file='05-小红书02-这碗面.html';  name='20-小红书02-这碗面';  w=1080; h=1440; scale=1 },
  @{ file='06-小红书03-拌面三步.html';name='20-小红书03-拌面三步';w=1080; h=1440; scale=1 },
  @{ file='07-小红书04-口味四选.html';name='20-小红书04-口味四选';w=1080; h=1440; scale=1 },
  @{ file='08-小红书05-价目.html';    name='20-小红书05-价目';    w=1080; h=1440; scale=1 },
  @{ file='09-小红书06-到店.html';    name='20-小红书06-到店';    w=1080; h=1440; scale=1 }
)

New-Item -ItemType Directory -Force -Path $pdf, $png | Out-Null

foreach ($j in $jobs) {
  $html = Join-Path $src $j.file
  if (-not (Test-Path -LiteralPath $html)) { Write-Warning "跳过（缺文件）：$($j.file)"; continue }
  $url = ([Uri]$html).AbsoluteUri
  $outPdf = Join-Path $pdf ($j.name + '.pdf')
  $outPng = Join-Path $png ($j.name + '.png')

  # 印刷 PDF：按 @page 物理尺寸输出，无页眉页脚
  & $chrome --headless --disable-gpu --no-pdf-header-footer --virtual-time-budget=20000 "--print-to-pdf=$outPdf" $url | Out-Null
  # 位图：按画布尺寸 × 倍率截图
  & $chrome --headless --disable-gpu --hide-scrollbars --virtual-time-budget=20000 `
      --force-device-scale-factor=$($j.scale) "--window-size=$($j.w),$($j.h)" "--screenshot=$outPng" $url | Out-Null

  if (Test-Path -LiteralPath $outPdf) { Write-Host "PDF  $($j.name).pdf" } else { Write-Warning "PDF 失败：$($j.name)" }
  if (Test-Path -LiteralPath $outPng) { Write-Host "PNG  $($j.name).png" } else { Write-Warning "PNG 失败：$($j.name)" }
}

Write-Host ''
Write-Host '完成。PDF 在 交付\PDF-印刷，PNG 在 交付\PNG。'
