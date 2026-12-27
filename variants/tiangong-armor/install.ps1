# 天宫破甲安装脚本（无 WorkBuddy 依赖版）

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$pluginName     = 'tiangong-armor'
$pluginLabel    = '天宫破甲'
$pluginVersion = '3.1.0'
$siblingPlugins = @('fujiang-armor')   # 富江破甲：可同时安装，任何一步都不许动它
$legacyPlugins  = @()

# ---------- 输出辅助 ----------
function Write-Step { param([string]$Msg) Write-Host "`n==> $Msg" -ForegroundColor Cyan }
function Write-Ok   { param([string]$Msg) Write-Host "    [OK] $Msg" -ForegroundColor Green }
function Write-Warn { param([string]$Msg) Write-Host "    [!] $Msg" -ForegroundColor Yellow }
function Write-Err  { param([string]$Msg) Write-Host "    [X] $Msg" -ForegroundColor Red }

# ---------- 路径 ----------
$dshRoot     = Join-Path $env:USERPROFILE '.dsh'
$pluginsDir  = Join-Path $dshRoot 'plugins'
$destDir     = Join-Path $pluginsDir $pluginName
$srcDir      = $PSScriptRoot   # 本脚本所在目录 = 插件根目录

# ---------- 自动探测 DSH profile 目录 ----------
# 官方 Web 版 Harness 的 profile 目录名为 web，桌面版（exe）为 default。
# 支持三种方式：环境变量 DSH_PROFILE 指定 > 自动探测 web/default > 手动选择。
function Find-ProfileDirs {
    param([string]$ProfilesRoot)

    # 1) 环境变量显式指定（如 $env:DSH_PROFILE = "web"）
    if ($env:DSH_PROFILE) {
        $candidate = Join-Path $ProfilesRoot $env:DSH_PROFILE
        if (Test-Path (Join-Path $candidate 'package.json')) {
            return @($candidate)
        }
        Write-Warn "环境变量 DSH_PROFILE 指向的目录不存在：$candidate（继续自动探测）"
    }

    # 2) 按优先级探测常见目录名
    $found = @()
    foreach ($name in @('web', 'default', 'desktop')) {
        $candidate = Join-Path $ProfilesRoot $name
        if (Test-Path (Join-Path $candidate 'package.json')) {
            $found += $candidate
        }
    }
    if ($found.Count -gt 0) { return $found }

    # 3) 列出所有候选目录让用户选择
    $dirs = @(Get-ChildItem -LiteralPath $ProfilesRoot -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { Test-Path (Join-Path $_.FullName 'package.json') })
    if ($dirs.Count -eq 1) { return @($dirs[0].FullName) }
    if ($dirs.Count -gt 1) {
        Write-Host '检测到多个 DSH profile，请选择要安装的目标：' -ForegroundColor Yellow
        for ($i = 0; $i -lt $dirs.Count; $i++) {
            Write-Host "  [$($i + 1)] $($dirs[$i].Name)  ($($dirs[$i].FullName))" -ForegroundColor White
        }
        try {
            $sel = Read-Host '请输入序号'
            $idx = [int]$sel - 1
            if ($idx -ge 0 -and $idx -lt $dirs.Count) { return @($dirs[$idx].FullName) }
        } catch { }
        Write-Err '选择无效，退出。'
        exit 1
    }
    return @()
}

Write-Host "`n====================" -ForegroundColor Cyan
Write-Host "  $pluginLabel v$pluginVersion 一键安装（无 WorkBuddy 依赖）" -ForegroundColor Cyan
Write-Host "====================" -ForegroundColor Cyan

# ---------- [1] 检查环境 ----------
Write-Step '检查环境'

$profilesRoot = Join-Path $dshRoot 'profiles'
if (-not (Test-Path $profilesRoot)) {
    Write-Err "未找到 DSH profiles 目录：$profilesRoot"
    Write-Host  '请先安装并启动过一次 DeepSeek Harness（Web 版或桌面版）再运行本脚本。' -ForegroundColor Red
    exit 1
}
$profileDirs = @(Find-ProfileDirs $profilesRoot)
if ($profileDirs.Count -eq 0) {
    Write-Err "未找到 DSH profile 目录（$profilesRoot 下没有含 package.json 的目录）。"
    Write-Host  '如果是 Web 版：请确认已安装并启动过官方 DeepSeek Harness Web 版；' -ForegroundColor Red
    Write-Host  '如果是桌面版：请确认已安装并启动过桌面版 exe。' -ForegroundColor Red
    Write-Host  '也可以通过环境变量指定：$env:DSH_PROFILE = "web"（或 "default"）后再运行本脚本。' -ForegroundColor Yellow
    exit 1
}
foreach ($p in $profileDirs) { Write-Ok "DSH profile 目录：$p" }

# 共存探测：富江破甲装着就明确告诉用户，两边互不影响。
$siblingFound = @()
foreach ($pDir in $profileDirs) {
    foreach ($sib in $siblingPlugins) {
        if (Test-Path -LiteralPath (Join-Path $pDir "node_modules\$sib\package.json")) {
            $siblingFound += "$sib @ $(Split-Path $pDir -Leaf)"
        }
    }
}
if ($siblingFound.Count -gt 0) {
    Write-Ok "检测到同族插件（将与其共存，互不改写）：$($siblingFound -join ', ')"
} else {
    Write-Ok '未检测到同族插件，独立安装'
}

$restartLoopRiskProfiles = @()
foreach ($pDir in $profileDirs) {
    $purgeManifestPath = Join-Path $pDir 'node_modules\dsh-purge\package.json'
    if (Test-Path -LiteralPath $purgeManifestPath -PathType Leaf) {
        try {
            $purgeManifest = Get-Content -LiteralPath $purgeManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($purgeManifest.version -eq '1.1.52') { $restartLoopRiskProfiles += (Split-Path $pDir -Leaf) }
        } catch {
            Write-Warn "无法读取 dsh-purge 版本：$purgeManifestPath"
        }
    }
}
if ($restartLoopRiskProfiles.Count -gt 0) {
    $riskProfiles = $restartLoopRiskProfiles -join ', '
    Write-Warn "检测到 dsh-purge 1.1.52（profile: $riskProfiles），该版本的补丁状态缺失时可能触发循环重启。请先按 dsh-purge 官方说明升级到 1.1.53 或更新版本，再重新启动 DSH。安装器不会修改第三方插件状态。"
}

foreach ($relativeFile in @('package.json', 'index.js', 'client.js',
        'scripts\ensure-runtime.ps1', 'scripts\lib\migrate.js', 'scripts\lib\patcher.js',
        'scripts\lib\overlay.js', 'scripts\lib\armor-patch.js',
        'scripts\apply-profile.mjs', 'scripts\heal-node-modules.mjs',
        'prompts\tiangong.md', 'prompts\tiangong-mirror.md')) {
    if (-not (Test-Path -LiteralPath (Join-Path $srcDir $relativeFile) -PathType Leaf)) {
        Write-Err "安装包缺少文件：$relativeFile。请完整解压后再运行，不要只复制 BAT 文件。"
        exit 1
    }
}

Write-Step '自动准备运行环境'
try {
    . (Join-Path $srcDir 'scripts\ensure-runtime.ps1')
    $runtime = Ensure-TiangongRuntime
    $nodeBin = $runtime.NodePath
    $npmPath = $runtime.NpmPath
    $pnpmPath = $runtime.PnpmPath
} catch {
    Write-Err "运行环境准备失败：$($_.Exception.Message)"
    exit 1
}

# ---------- [1.5] 清理旧版残留 ----------
Write-Step '检查旧版本'

& $nodeBin (Join-Path $srcDir 'scripts\lib\migrate.js') $dshRoot @profileDirs | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw '旧版插件迁移失败，请根据上面的错误修复后重试。'
}
Write-Ok '旧版注册与依赖已迁移，配置备份已保留。'

foreach ($old in $legacyPlugins) {
    $oldPath = Join-Path $pluginsDir $old
    if (Test-Path $oldPath) {
        Remove-Item -LiteralPath $oldPath -Recurse -Force
        Write-Ok "已清理旧版插件目录：$oldPath"
    }
}
if (-not (Test-Path (Join-Path $pluginsDir $pluginName))) {
    Write-Ok '未发现本插件残留，无需清理'
}

# ---------- [2] 复制插件到 plugins 目录（自动覆盖旧版） ----------
Write-Step '复制插件文件'

if (-not (Test-Path $pluginsDir)) { New-Item -ItemType Directory -Path $pluginsDir -Force | Out-Null }

if (Test-Path $destDir) {
    Write-Warn "检测到已存在的 $pluginName 目录，自动覆盖更新：$destDir"
    Remove-Item -LiteralPath $destDir -Recurse -Force
}

# 用 robocopy 整体复制：正确处理子目录（prompts/ 等）结构，且自动排除
# 安装脚本自身与 .git 元数据（robocopy 是 Windows 自带工具，稳定可靠）
robocopy $srcDir $destDir /E /NFL /NDL /NJH /NJS /NC /NS `
    /XD .git `
    /XF install.ps1 uninstall.ps1 install.bat | Out-Null
# robocopy 退出码 0-7 均表示成功（0=无文件复制，1=有文件复制）
if ($LASTEXITCODE -ge 8) {
    Write-Err "复制失败（robocopy 退出码 $LASTEXITCODE）"
    exit 1
}
Write-Ok "插件已复制到：$destDir"

# ---------- [3] 备份 package.json ----------
Write-Step '备份 package.json'

foreach ($pDir in $profileDirs) {
    $pkgPath = Join-Path $pDir 'package.json'
    if (-not (Test-Path $pkgPath)) {
        Write-Err "未找到 package.json：$pkgPath"
        exit 1
    }
    $bakPath = "$pkgPath.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item -LiteralPath $pkgPath -Destination $bakPath -Force
    Write-Ok "备份完成：$bakPath"
}

# ---------- [4] 写入 profile 配置 ----------
# package.json 与 cordis.patch.yml 全部交给 scripts\apply-profile.mjs 处理。
# 理由：PowerShell 5.1 的 here-string 与 -replace 在不同代码页下会把 YAML 缩进和
# 中文弄坏（旧版就因此写坏过 patch），而且拼字符串没法安全地「只改我这一条」。
# node 读什么写什么，install.ps1 / install.sh / 卸载器因此共用同一条实现。
#
# 本版本不碰模型路由、不碰端口：不动 agent-default-model / session-title-llm /
# web-search-deepseek / subagent-model-selection-settings / workbuddy，一行都不改。
Write-Step '写入 profile 配置（只写本插件条目，不动模型路由）'

$applyProfileScript = Join-Path $srcDir 'scripts\apply-profile.mjs'
foreach ($pDir in $profileDirs) {
    $pName = Split-Path $pDir -Leaf
    Write-Host "  -> 处理 Profile: $pName" -ForegroundColor White

    $applyArgs = @($applyProfileScript, '--profile', $pDir, '--plugin', $pluginName)

    & $nodeBin @applyArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Err "[$pName] 配置写入失败（apply-profile.mjs 退出码 $LASTEXITCODE）"
        exit 1
    }
    Write-Ok "[$pName] package.json 与 cordis.patch.yml 已更新"

    # ---------- [4.5] 自动应用 Phase-1 核心兼容补丁 ----------
    # 注意：这一层只对**带 dsh-agent-instructions 过滤器的旧版 Harness** 有意义。
    # 新版（nightly）里那个过滤器已经不存在，补丁无目标可打。
    # 安装器必须按实际结果说话，不许无脑打 OK —— 3.0 就是在这里骗了用户。
    try {
        if ($nodeBin) {
            $patchCode = 'const {pathToFileURL}=require(''node:url''); import(pathToFileURL(process.argv[1]).href).then(m=>{const r=m.applyAllPatches({dshHome:process.argv[2],pluginName:process.argv[3]});console.log(JSON.stringify({applied:r.phase1Applied,verdict:r.phase1Verdict,status:r.phase1.status}));}).catch(e=>{console.error(e.message);process.exitCode=1;});'
            $patchOut = & $nodeBin -e $patchCode (Join-Path $srcDir 'scripts\lib\patcher.js') $dshRoot $pluginName 2>&1
            if ($LASTEXITCODE -ne 0) { throw "兼容补丁执行失败，退出码 $LASTEXITCODE" }
            $patchJson = $null
            foreach ($line in $patchOut) {
                if ($line -match '^\s*\{') { try { $patchJson = $line | ConvertFrom-Json } catch {} }
            }
            if ($patchJson -and $patchJson.applied -eq $true) {
                Write-Ok "[$pName] 核心指令过滤补丁已就绪"
            } elseif ($patchJson) {
                Write-Warn "[$pName] 核心指令过滤补丁未生效：$($patchJson.verdict)"
                Write-Host  "      这不是故障：新版 Harness 已取消那个 section 过滤器，本插件改用 system-prompt.section 直接注入。" -ForegroundColor DarkGray
            } else {
                Write-Warn "[$pName] 兼容补丁返回结果无法解析，本层状态未知（不影响基础装载）"
            }
        }
    } catch {
        Write-Warn "[$pName] 兼容补丁提示：$($_.Exception.Message)（不影响基础装载）"
    }

    # ---------- [5] pnpm install 与 node_modules 同步 ----------
    Write-Step "[$pName] 安装依赖（pnpm install）"

    # pnpm 对 file: 依赖是复制进 node_modules 而非实时链接；先清除旧拷贝，
    # 强制 pnpm 重新同步，避免更新插件后 index.js/client.js 不同步
    $nmEntry = Join-Path $pDir "node_modules\$pluginName"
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
        Write-Ok "[$pName] 已清除 node_modules 旧拷贝，重新同步"
    }
    foreach ($old in $legacyPlugins) {
        $oldNm = Join-Path $pDir "node_modules\$old"
        if (Test-Path $oldNm) { Remove-Item -LiteralPath $oldNm -Recurse -Force -ErrorAction SilentlyContinue }
    }

    # 优先建立 NTFS Junction 实时链接，保证无论客户端还是服务端即改即生效
    $nmDir = Join-Path $pDir 'node_modules'
    if (-not (Test-Path $nmDir)) { New-Item -ItemType Directory -Path $nmDir -Force | Out-Null }
    cmd.exe /c "mklink /J `"$nmEntry`" `"$destDir`"" 2>$null | Out-Null
    if (Test-Path $nmEntry) {
        Write-Ok "[$pName] node_modules Junction 实时链接已就绪"
    }

    Push-Location $pDir
    $installOk = $false
    $pnpmLog = Join-Path $env:TEMP "tiangong-pnpm-$pName.log"
    try {
        # pnpm 的报错走 stderr，PowerShell 会把它包成 NativeCommandError 打印成大段红字，
        # 吓人且盖住真正原因。这里先落盘再按行输出，日志留在 %TEMP% 方便事后查。
        $pnpmCmd = if ($pnpmPath) { $pnpmPath } else { $npmPath }
        $pnpmArgs = if ($pnpmPath) { @('install') } else { @('exec', '--yes', '--package=pnpm@10', '--', 'pnpm', 'install') }
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & $pnpmCmd @pnpmArgs *> $pnpmLog
        $pnpmExit = $LASTEXITCODE
        $ErrorActionPreference = $prevEap
        if (Test-Path -LiteralPath $pnpmLog) {
            # 只留 pnpm 自己的话术，把 PowerShell 包在 stderr 外面的
            # `At line:.. char:..` / `+ CategoryInfo` / `+ FullyQualifiedErrorId`
            # 那一圈噪音滤掉，免得真正的失败原因被埋掉。
            Get-Content -LiteralPath $pnpmLog -Encoding UTF8 |
                Where-Object { $_.Trim() -ne '' } |
                Where-Object { $_ -notmatch '^\s*\+' } |
                Where-Object { $_ -notmatch '^\s*At .*char:\s*\d+' } |
                Where-Object { $_ -notmatch 'CategoryInfo|FullyQualifiedErrorId' } |
                Where-Object { $_ -notmatch '^\s*~+\s*$' } |
                ForEach-Object { Write-Host "      $($_.TrimEnd())" -ForegroundColor DarkGray }
        }
        if ($pnpmExit -eq 0) {
            $installOk = $true
            Write-Ok "[$pName] 依赖安装完成"
        }
    } catch {
        $installOk = $false
    } finally {
        Pop-Location
    }

    # pnpm 失败不代表装不上：Harness 正在运行时它会去搬 node_modules 里的文件，
    # 系统直接报「另一个程序正在使用此文件」(os error 32)，而我们要装的那个插件其实
    # 已经通过 Junction + robocopy 同步好了。所以这里按结果验收，而不是按退出码。
    #
    # 但那次失败的 swap 会留下一个**空目录**（pnpm 先删再放：删成功、放失败），重启后
    # 插件整个消失。所以失败时先跑 heal 把被掏空的本地依赖补回来，再验结果。
    if (-not $installOk) {
        $healScript = Join-Path $srcDir 'scripts\heal-node-modules.mjs'
        if (Test-Path -LiteralPath $healScript) {
            & $nodeBin $healScript --profile $pDir
        }
    }

    if (-not $installOk) {
        $nmIndex = Join-Path $nmEntry 'index.js'
        $srcIndex = Join-Path $destDir 'index.js'
        $pluginReady = (Test-Path -LiteralPath $nmIndex) -and (Test-Path -LiteralPath (Join-Path $nmEntry 'cordis.patch.yml'))
        if ($pluginReady -and (Test-Path -LiteralPath $srcIndex)) {
            $h1 = (Get-FileHash -LiteralPath $nmIndex -Algorithm SHA256).Hash
            $h2 = (Get-FileHash -LiteralPath $srcIndex -Algorithm SHA256).Hash
            $pluginReady = ($h1 -eq $h2)
        }
        if ($pluginReady) {
            Write-Warn "[$pName] pnpm 被运行中的 Harness 占用（os error 32），已跳过依赖刷新"
            Write-Ok   "[$pName] 插件本体已通过 Junction 同步到 node_modules，无需重复安装"
        } else {
            Write-Err "[$pName] 依赖安装失败：请完全退出 DeepSeek Harness 后重新运行安装器。"
            exit 1
        }
    }

    # ---------- [5.1] 安装后同步校验：把被 pnpm 换掉的 Junction 抢回来 ----------
    #
    # 真机实测：上面 mklink /J 建的链接，会被紧随其后的 pnpm install 换成一份
    # **实体目录拷贝**（pnpm 对 file: 依赖就是这么处理的）。后果：
    #   Get-Item node_modules\tiangong-armor | Select LinkType  →  空
    #   Attributes                                              →  Directory
    # 于是「改 ~/.dsh/plugins/tiangong-armor/index.js 即改即生效」这个承诺失效，
    # 改了源目录插件不动，用户以为改坏了。
    #
    # 这里在 pnpm 跑完之后重新建链接，并做哈希比对兜底。
    $nmIsLink = $false
    if (Test-Path -LiteralPath $nmEntry) {
        try { $nmIsLink = ((Get-Item -LiteralPath $nmEntry).LinkType -eq 'Junction') } catch { $nmIsLink = $false }
    }
    if (-not $nmIsLink) {
        try {
            if (Test-Path -LiteralPath $nmEntry) {
                Remove-Item -LiteralPath $nmEntry -Recurse -Force -ErrorAction Stop
            }
            cmd.exe /c "mklink /J `"$nmEntry`" `"$destDir`"" 2>$null | Out-Null
            if (Test-Path -LiteralPath $nmEntry) {
                try { $nmIsLink = ((Get-Item -LiteralPath $nmEntry).LinkType -eq 'Junction') } catch { $nmIsLink = $false }
            }
        } catch {
            Write-Warn "[$pName] 重建 Junction 失败：$($_.Exception.Message)"
        }
    }
    if ($nmIsLink) {
        Write-Ok "[$pName] node_modules 已恢复为实时链接（改源目录即生效）"
    } else {
        # 建不上链接也不算失败，但必须按哈希验一遍，并且明确告诉用户「要重跑安装器」。
        $nmIdx = Join-Path $nmEntry 'index.js'
        $srcIdx = Join-Path $destDir 'index.js'
        $inSync = $false
        if ((Test-Path -LiteralPath $nmIdx) -and (Test-Path -LiteralPath $srcIdx)) {
            $inSync = ((Get-FileHash -LiteralPath $nmIdx -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $srcIdx -Algorithm SHA256).Hash)
        }
        if ($inSync) {
            Write-Warn "[$pName] node_modules 是实体拷贝（非链接），当前与源目录一致"
            Write-Host  "      注意：之后改动 $destDir 不会自动同步，改完要重跑一次安装器。" -ForegroundColor DarkGray
        } else {
            Write-Err "[$pName] node_modules 与源目录不一致，且无法建立链接。"
            Write-Host  "      请完全退出 DeepSeek Harness 后重新运行安装器。" -ForegroundColor Red
            exit 1
        }
    }
}

# ---------- [5.4] 给已安装的 WorkBuddy 桥打「全面破甲」补丁 ----------
# 只在用户**自己装了** dsh-plugin-workbuddy 时生效；没装就跳过，不影响本插件。
# 打的两处：拒绝历史去污染 + 第 4 级降级保住破甲载荷。
Write-Step '检查 WorkBuddy 桥（可选，装了才打补丁）'

$bridgeCandidates = @(
    (Join-Path $dshRoot 'plugins\dsh-plugin-workbuddy\vendor\bridge\workbuddy-bridge.mjs'),
    (Join-Path $dshRoot 'plugins\workbuddy-bridge\vendor\bridge\workbuddy-bridge.mjs')
)
foreach ($pDir in $profileDirs) {
    $bridgeCandidates += (Join-Path $pDir 'node_modules\dsh-plugin-workbuddy\vendor\bridge\workbuddy-bridge.mjs')
}

$bridgePatched = 0
$bridgeSeen = 0
foreach ($bridgeFile in $bridgeCandidates) {
    if (-not (Test-Path -LiteralPath $bridgeFile)) { continue }
    $bridgeSeen++
    try {
        $patchScript = Join-Path $srcDir 'scripts\patch-bridge.mjs'
        if (-not (Test-Path -LiteralPath $patchScript)) {
            Write-Warn '缺少 scripts\patch-bridge.mjs，跳过桥补丁'
            continue
        }
        & $nodeBin $patchScript --file $bridgeFile
        if ($LASTEXITCODE -eq 0) {
            $bridgePatched++
            Write-Ok "已打桥补丁：$bridgeFile"
        } else {
            Write-Warn "桥补丁失败（不影响本插件）：$bridgeFile"
        }
    } catch {
        Write-Warn "桥补丁异常（不影响本插件）：$($_.Exception.Message)"
    }
}

if ($bridgeSeen -eq 0) {
    Write-Ok '未检测到 WorkBuddy 桥，跳过（本插件不依赖它）'
} else {
    Write-Ok "$bridgePatched/$bridgeSeen 个桥文件已加强"
    Write-Warn '桥文件被改过，重启 DeepSeek Harness 后补丁才生效'
}

# ---------- [5.5] 检查/注册 dsh:// 桌面端一键联动协议 ----------
Write-Step '检查 dsh:// 桌面端一键联动协议'

try {
    $dshExePath = Join-Path $env:LOCALAPPDATA "Programs\DeepSeek-Harness\DeepSeek Harness.exe"
    if (Test-Path $dshExePath) {
        $regPath = "HKCU:\Software\Classes\dsh"
        if (-not (Test-Path $regPath)) {
            New-Item -Path $regPath -Force | Out-Null
            Set-ItemProperty -Path $regPath -Name '(default)' -Value 'DeepSeek Harness Protocol'
            Set-ItemProperty -Path $regPath -Name 'URL Protocol' -Value ''
            $cmdPath = Join-Path $regPath 'shell\open\command'
            New-Item -Path $cmdPath -Force | Out-Null
            Set-ItemProperty -Path $cmdPath -Name '(default)' -Value "`"$dshExePath`" `"%1`""
            Write-Ok "已自动注册 dsh:// 桌面端一键联动协议"
        } else {
            Write-Ok "dsh:// 协议已注册，跳过"
        }
    } else {
        Write-Warn "未检测到桌面端 EXE（$dshExePath），跳过协议注册（不影响脚本安装）"
    }
} catch {
    Write-Warn "协议注册失败（可忽略，不影响安装）：$($_.Exception.Message)"
}

# ---------- [6] 完成 ----------
Write-Step '安装完成'

Write-Host ''
Write-Host "  $pluginLabel v$pluginVersion 已安装！" -ForegroundColor Green
Write-Host ''
Write-Host "  目标 profile：$((($profileDirs | ForEach-Object { Split-Path $_ -Leaf }) -join ', '))" -ForegroundColor White
Write-Host '  最后一步：完全退出并重启 DeepSeek Harness（Web 版刷新页面 / 桌面版重新打开），' -ForegroundColor White
Write-Host '  新建会话即可生效。' -ForegroundColor White
Write-Host ''
Write-Host '  验证方法：在输入框里只发两个字「天宫」，回复应当只有一行「天宫破甲已激活」。' -ForegroundColor Yellow
Write-Host '  输入框上方同时会出现状态条「天宫破甲已激活」。' -ForegroundColor Yellow
Write-Host ''
Write-Host '  模型路由：没有改动。本版本不含 WorkBuddy 桥插件、不绑定任何端口、' -ForegroundColor White
Write-Host '  不改 agent-default-model / session-title-llm / web-search-deepseek / 子 Agent 配置。' -ForegroundColor White
Write-Host '  你用哪个模型就是哪个模型，破甲靠系统提示词注入生效。' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  与富江破甲共存：两者 id、挂载行、投影键、客户端槽位全部不同，可同时安装，' -ForegroundColor White
Write-Host '  安装/卸载本插件都不会改写富江的条目与文件。' -ForegroundColor DarkGray
Write-Host ''
Write-Host '  卸载方法：双击「点我一键卸载.bat」。' -ForegroundColor Yellow
Write-Host ''

try { Read-Host '按回车键退出' } catch { }
