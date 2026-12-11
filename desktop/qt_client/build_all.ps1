# 四个 exe 一起编：64 / 32 位 × 学号登录 / 姓名登录，拷进「发布」并改成发版用的名字。
#   powershell -File build_all.ps1 [-Version 4.20.0]
param([string]$Version = '4.20.0')
$q = $PSScriptRoot
$rel = Join-Path $q ([string][char]0x53D1 + [char]0x5E03)   # 发布（脚本里不放中文，PS 5.1 按 ANSI 读）
New-Item -ItemType Directory -Force $rel | Out-Null
$jobs = @(
    @{ Arch = '';    Suffix = '';      Args = @();                Dir = 'Release';          Name = "StudentClient-$Version-x64.exe" },
    @{ Arch = '';    Suffix = '-name'; Args = @('-DNAME_LOGIN=ON'); Dir = 'Release-name';     Name = "StudentClient-$Version-NameLogin-x64.exe" },
    @{ Arch = 'x86'; Suffix = '';      Args = @();                Dir = 'Release-x86';      Name = "StudentClient-$Version-x86.exe" },
    @{ Arch = 'x86'; Suffix = '-name'; Args = @('-DNAME_LOGIN=ON'); Dir = 'Release-name-x86'; Name = "StudentClient-$Version-NameLogin-x86.exe" }
)
foreach ($j in $jobs) {
    $env:ARCH = $j.Arch; $env:BUILD_SUFFIX = $j.Suffix
    $extra = ($j.Args + "-DCLIENT_VERSION=$Version" | ForEach-Object { "`"$_`"" }) -join ' '
    cmd /c "`"$q\build.bat`" Release $extra" 2>&1 | Select-String ' error |FAILED' | ForEach-Object Line
    if ($LASTEXITCODE -ne 0) { throw "build failed: $($j.Dir)" }
    Copy-Item "$q\build\$($j.Dir)\StudentClient.exe" (Join-Path $rel $j.Name) -Force
}
$env:ARCH = ''; $env:BUILD_SUFFIX = ''
Get-ChildItem $rel -Filter *.exe | ForEach-Object { '{0,-48} {1,6:N1} MB' -f $_.Name, ($_.Length / 1MB) }
