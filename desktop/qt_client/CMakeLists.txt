cmake_minimum_required(VERSION 3.15)
if(POLICY CMP0091)
  cmake_policy(SET CMP0091 NEW)
endif()
project(student_client_qt LANGUAGES CXX)

# 学生端 C++ Qt 版。只依赖静态 Qt 5.15 + Windows 自带的库（WinHTTP 等），
# 出来是一个不带任何 DLL 的 exe，Win7 起都能跑。
#
#   cmake -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_PREFIX_PATH=<静态 Qt>
#   -DNAME_LOGIN=ON          打「姓名登录版」（对应 Python 版 build.py --name-login）
#   -DBAKED_SERVER=地址       烤进默认教师端地址（对应 build.py --server）

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_AUTOMOC ON)
set(CMAKE_AUTORCC ON)

option(NAME_LOGIN "姓名登录版" OFF)
set(BAKED_SERVER "" CACHE STRING "打包时烤进去的教师端地址")
set(CLIENT_VERSION "4.20.3" CACHE STRING "学生端版本号")
set(UPDATE_URL "c200108/A_System_of_WFXXKJ_Simulating_Examination" CACHE STRING "检查更新的源（GitHub 仓库或清单地址，几个用逗号隔开）")
set(CHANNEL "online" CACHE STRING "更新渠道 online / lan")

if(MSVC)
  add_compile_options(/utf-8 /W3 /permissive-)
  add_compile_definitions(_CRT_SECURE_NO_WARNINGS NOMINMAX WIN32_LEAN_AND_MEAN UNICODE _UNICODE)
endif()

find_package(Qt5 REQUIRED COMPONENTS Core Gui Widgets)

string(TIMESTAMP BUILD_STAMP "%Y-%m-%d %H:%M" )
configure_file(src/build_info.h.in ${CMAKE_CURRENT_BINARY_DIR}/build_info.h @ONLY)

# ---------------------------------------------------------------- 核心层（不碰界面，测试也链它）
add_library(client_core STATIC
  src/core/pyfmt.cpp
  src/core/pyrandom.cpp
  src/core/shuffle.cpp
  src/core/textio.cpp
  src/core/zipio.cpp
  src/core/xmltree.cpp
  src/core/docx.cpp
  src/core/snapshot.cpp
  src/core/states.cpp
  src/core/package.cpp
  src/core/store.cpp
  src/core/slot.cpp
  src/core/http.cpp
  src/core/api.cpp
  src/core/address.cpp
  src/core/pathutil.cpp
  src/core/desk.cpp
  src/core/cleanup.cpp
)
target_include_directories(client_core PUBLIC src ${CMAKE_CURRENT_BINARY_DIR} ${Qt5Gui_PRIVATE_INCLUDE_DIRS})
target_link_libraries(client_core PUBLIC Qt5::Core Qt5::Gui winhttp ws2_32 iphlpapi advapi32 bcrypt user32 shell32)

# ---------------------------------------------------------------- 对照测试用的命令行
add_executable(qt_core_cli tests/core_cli.cpp)
target_link_libraries(qt_core_cli client_core)

# ---------------------------------------------------------------- 学生端 exe
string(REGEX MATCHALL "[0-9]+" _v "${CLIENT_VERSION}")
list(APPEND _v 0 0 0)
list(GET _v 0 VER_MAJOR)
list(GET _v 1 VER_MINOR)
list(GET _v 2 VER_PATCH)
# 图标按位数区分：64 位蓝色，32 位蓝红（橙色）
if(CMAKE_SIZEOF_VOID_P EQUAL 4)
  set(APP_ICON "${CMAKE_CURRENT_SOURCE_DIR}/../图标/考试客户端-蓝红.ico")
else()
  set(APP_ICON "${CMAKE_CURRENT_SOURCE_DIR}/../图标/考试客户端.ico")
endif()
# 地址槽占位：标记 + 120 个 ~（和 client/slot.py、服务端 client_exe.py 一样）
string(REPEAT "~" 120 _fill)
set(SLOT_PLACEHOLDER "WFXXKJ-SERVER=${_fill}")
configure_file(res/app.rc.in ${CMAKE_CURRENT_BINARY_DIR}/app.rc @ONLY)

add_executable(StudentClient WIN32
  src/app/main.cpp
  src/app/selftest.cpp
  src/app/app.cpp
  src/app/updater.cpp
  src/ui/theme.cpp
  src/ui/common.cpp
  src/ui/login.cpp
  src/ui/shellpage.cpp
  src/ui/checkin.cpp
  src/ui/dragboard.cpp
  src/ui/exampage.cpp
  src/ui/donepage.cpp
  src/app/scriptrun.cpp
  res/res.qrc
  ${CMAKE_CURRENT_BINARY_DIR}/app.rc
)
target_link_libraries(StudentClient client_core Qt5::Widgets user32 shell32 ole32 winmm)
get_target_property(_qt_core_type Qt5::Core TYPE)
if(_qt_core_type STREQUAL "STATIC_LIBRARY")
  target_link_libraries(StudentClient Qt5::QWindowsIntegrationPlugin Qt5::QOffscreenIntegrationPlugin)
endif()

set(_targets client_core qt_core_cli StudentClient)

foreach(t ${_targets})
  if(_qt_core_type STREQUAL "STATIC_LIBRARY")
    set_property(TARGET ${t} PROPERTY MSVC_RUNTIME_LIBRARY "MultiThreaded")
  endif()
endforeach()
