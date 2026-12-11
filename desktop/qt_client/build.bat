@echo off
rem Build the C++ Qt student client with the static Qt.
rem   build.bat [Release^|RelWithDebInfo] [extra cmake args...]
rem   set BUILD_SUFFIX=-name  then  build.bat Release "-DNAME_LOGIN=ON"
rem   set ARCH=x86 for the 32-bit build (static Qt in qt5-static-x86, output build\<cfg><suffix>-x86)
setlocal
set HERE=%~dp0
set CFG=%1
if "%CFG%"=="" set CFG=Release
set QT=C:\Users\czr\AppData\Local\Temp\qt5-static\install
set VCVARS=vcvars64.bat
set ARCHDIR=
if /i "%ARCH%"=="x86" (
  set QT=C:\Users\czr\AppData\Local\Temp\qt5-static-x86\install
  set VCVARS=vcvarsamd64_x86.bat
  set ARCHDIR=-x86
)
set NINJA=D:\anaconda3\Library\bin\ninja.exe
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\%VCVARS%" >nul 2>nul
set BUILD=%HERE%build\%CFG%%BUILD_SUFFIX%%ARCHDIR%
cmake -S "%HERE%." -B "%BUILD%" -G Ninja -DCMAKE_MAKE_PROGRAM=%NINJA% -DCMAKE_BUILD_TYPE=%CFG% -DCMAKE_PREFIX_PATH=%QT% %2 %3 %4 %5 %6 || exit /b 1
cmake --build "%BUILD%" || exit /b 1
