# 天宫破甲卸载脚本（无 WorkBuddy 依赖版）

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$pluginName     = 'tiangong-armor'
$pluginLabel    = '天宫破甲'
$targetPlugins  = @($pluginName)
$siblingPlugins = @('fujiang-armor')   # 共存插件，卸载时绝不触碰

function Write-Step { param([string]$Msg) Write-Host "`n==> $Msg" -ForegroundColor Cyan }
function Write-Ok   { param([string]$Msg) Write-Host "    [OK] $Msg" -ForegroundColor Green }
function Write-Warn { param([string]$Msg) Write-Host "    [!] $Msg" -ForegroundColor Yellow }

$dshRoot     = Join-Path $env:USERPROFILE '.dsh'
$pluginsDir  = Join-Path $dshRoot 'plugins'

# node：卸载走 package.json / cordis.patch.yml 的条目级清理，交给安装包里的
# scripts\apply-profile.mjs（与安装共用同一实现，避免正则吃掉相邻条目）。
$nodeBin = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\node.exe')
) | Where-Object { Test-Path $_ } | Select-Object -First 1

$applyProfileScript = @(
    (Join-Path $PSScriptRoot 'scripts\apply-profile.mjs'),
    (Join-Path $pluginsDir "$pluginName\scripts\apply-profile.mjs")
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

Write-Step '查找 profile 配置'
$profilesRoot = Join-Path $dshRoot 'profiles'
$dirs = @()
if (Test-Path -LiteralPath $profilesRoot) {
    $dirs = @(Get-ChildItem -LiteralPath $profilesRoot -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { Test-Path (Join-Path $_.FullName 'package.json') } |
        ForEach-Object { $_.FullName })
}

if ($dirs.Count -eq 0) {
    Write-Warn "未找到任何 profile（$profilesRoot），只清理插件目录。"
}

foreach ($pDir in $dirs) {
    $pName = Split-Path $pDir -Leaf

    if ($nodeBin -and $applyProfileScript) {
        # 一条命令做完：package.json 依赖、插件挂载条目。
        # 每个条目都带判定条件，用户自己写的配置不会被顺带删掉。
        #
        # 明确不动的东西：
        #   - fujiang-armor 的依赖与 `- insert:` 条目（共存插件）；
        #   - 如果富江还在用同一条 system-prompt，那条全局覆盖也留着（删了富江会失效）；
        #   - 模型路由与端口配置（本插件从未写过它们）。
        & $nodeBin $applyProfileScript --profile $pDir --plugin $pluginName --remove
        if ($LASTEXITCODE -ne 0) {
            Write-Warn "[$pName] apply-profile.mjs 退出码 $LASTEXITCODE，改用兜底清理"
        } else {
            Write-Ok "[$pName] 已清理 package.json 与 cordis.patch.yml 中的插件配置"
        }
    } else {
        Write-Warn "[$pName] 未找到 node 或 apply-profile.mjs，跳过配置清理（请手工删除该插件条目）"
    }

    # 清除 node_modules 中的软链/拷贝（只清自己）
    foreach ($old in $targetPlugins) {
        $nmEntry = Join-Path $pDir "node_modules\$old"
        if (Test-Path $nmEntry) {
            try {
                if ((Get-Item $nmEntry).LinkType -eq 'Junction') {
                    cmd.exe /c "rmdir `"$nmEntry`"" 2>$null | Out-Null
                } else {
                    Remove-Item -LiteralPath $nmEntry -Recurse -Force
                }
            } catch {
                Remove-Item -LiteralPath $nmEntry -Recurse -Force -ErrorAction SilentlyContinue
            }
            Write-Ok "[$pName] 已清理 node_modules\$old"
        }
    }

    Push-Location $pDir
    try { pnpm install | Out-Null } catch { } finally { Pop-Location }
}

foreach ($p in $targetPlugins) {
    $tDir = Join-Path $pluginsDir $p
    if (Test-Path $tDir) {
        Remove-Item -LiteralPath $tDir -Recurse -Force
        Write-Ok "已删除插件目录：$p"
    }
}

foreach ($sib in $siblingPlugins) {
    if (Test-Path (Join-Path $pluginsDir $sib)) {
        Write-Host "    同族插件 $sib 保留原样（未触碰）" -ForegroundColor DarkGray
    }
}

Write-Ok "$pluginLabel 卸载完成，请重启 DeepSeek Harness。"
