<div align="center">

<img src="docs/images/logo.svg" width="112" alt="WFXXKJ 信息科技教学与考试平台">

# WFXXKJ 信息科技教学与考试平台

**面向中小学信息科技课的一体化教学平台：组卷、考试、机房真机操作判分、打字训练、成绩分析，一套系统全部覆盖。**

![服务端](https://img.shields.io/badge/服务端-2.39-2346d8)
![学生端](https://img.shields.io/badge/学生端-4.20-2346d8)
![教师端APP](https://img.shields.io/badge/教师端APP-5.5-2346d8)
![部署](https://img.shields.io/badge/部署-Docker%20一键-059669)
![兼容](https://img.shields.io/badge/学生机-Win7%20起-059669)
![版权](https://img.shields.io/badge/版权-保留所有权利-555)

[功能](#-核心功能) · [界面](#-界面预览) · [快速开始](#-快速开始) · [使用流程](#-使用流程) · [注意事项](#-注意事项) · [版权](#-版权与许可)

</div>

---

## 📌 项目简介

WFXXKJ 信息科技教学与考试平台是为中小学信息科技（信息技术）学科设计的教学与测评系统。教师在网页后台完成题库建设、组卷、发布考试和成绩分析；学生通过浏览器或机房 Windows 客户端参加考试和打字训练。选择、判断、填空题由服务器自动判分，Windows 与 WPS 真机操作题由学生端采集操作结果后自动判分。

| 版本 | 适用场景 | 仓库 |
|---|---|---|
| **在线版**（本仓库） | 学校服务器或云服务器，Docker 部署，全校共用 | [A_System_of_WFXXKJ_Simulating_Examination](https://github.com/c200108/A_System_of_WFXXKJ_Simulating_Examination) |
| **机房局域网版** | 无外网的 Windows 7 机房，一台教师机即服务器 | [A_System_of_WFXXKJ_Simulating_Examination_LAN](https://github.com/c200108/A_System_of_WFXXKJ_Simulating_Examination_LAN) |

## ✨ 核心功能

| 模块 | 能力 |
|---|---|
| **题库** | 选择、多选、判断、填空、操作题；Excel/CSV 批量导入，Word 试卷转题库；题干查重；知识范围分类；停用与批量操作 |
| **仿真操作题** | 网页内拖拽、热区点选、流程图、命令行等仿真题型，自动判分 |
| **组卷** | 按大题、题型和知识范围均衡抽题；选择判断题乱序、选项乱序；答案卷；试卷存档；导出 Excel 和学生答题网页 |
| **考试** | 按班级发布；每位学生独立抽卷；倒计时与到点强制交卷；临时保存；重考次数与交卷门槛；签到自动认座 |
| **判分与批阅** | 题目下发时不含答案，判分全部在服务器完成；机判不了的操作题进入待批阅；支持重判 |
| **机房学生端** | Windows 桌面客户端（C++ Qt，单文件，Win7 起可用），操作题在真实的资源管理器、记事本、WPS 中完成，交卷自动判分 |
| **成绩分析** | 分数段分布、班级对比、箱线图、每题得分率、难度与区分度、知识范围掌握情况、自动结论；成绩与错题导出 Excel |
| **打字训练** | 打字入门、英文、中文、自由练习与整篇文章；速度曲线与历次成绩；可选闯关小游戏 |
| **班级与学情** | 学生与班级管理、学号或姓名登录、学生学情与打字学情 |
| **教师协作** | 实时通讯、机房使用表、个人云盘（可选在线编辑 Office 文档）、反馈 |
| **教师端 APP** | 安卓原生 APP（安卓 10 起），组卷、题库、考试、成绩随时处理 |
| **运维** | Docker 一键部署与升级；网页端数据备份、还原与一键更新；可选 HTTPS |

## 🖼 界面预览

<table>
<tr>
<td width="50%" valign="top"><img src="docs/images/screenshot-dashboard.jpg" alt="教师工作台"><p align="center">教师工作台</p></td>
<td width="50%" valign="top"><img src="docs/images/screenshot-analysis.jpg" alt="成绩分析"><p align="center">成绩分析</p></td>
</tr>
<tr>
<td width="50%" valign="top"><img src="docs/images/screenshot-exam.jpg" alt="学生答题"><p align="center">学生答题</p></td>
<td width="50%" valign="top"><img src="docs/images/screenshot-typing.jpg" alt="打字训练"><p align="center">打字训练</p></td>
</tr>
</table>

> 截图中的学校、班级和学生均为演示数据。

## 🚀 快速开始

> 本软件保留所有权利。部署到学校或用于任何商业用途前，请先通过 [Issues](../../issues) 联系作者获取授权。

### 方式一：Linux 服务器部署（推荐，全校使用）

**准备**：一台 Linux 服务器（推荐 Ubuntu 22.04 及以上，建议 2 核 4 GB 内存、预留 3 GB 磁盘）。

**全新服务器一条命令完成**（自动安装 git 与 Docker、下载代码并部署）：

```bash
curl -fsSL https://raw.githubusercontent.com/c200108/A_System_of_WFXXKJ_Simulating_Examination/main/scripts/bootstrap.sh | sudo bash
```

**或按步骤部署**：

1. **安装 Docker**：`curl -fsSL https://get.docker.com | sh`（国内服务器可先运行 `scripts/setup-docker-cn.sh`）。
2. **下载代码**
   ```bash
   git clone https://github.com/c200108/A_System_of_WFXXKJ_Simulating_Examination.git
   cd A_System_of_WFXXKJ_Simulating_Examination
   ```
3. **一键部署**
   ```bash
   chmod +x deploy.sh && sudo ./deploy.sh
   ```
   脚本会生成 `.env`，并为数据库密码、`JWT_SECRET` 和管理员密码自动生成随机值，随后构建、启动并检查服务。
4. **放行端口**：在服务器防火墙或云服务器安全组中放行 `8080`（即 `.env` 中的 `WEB_PORT`）。
5. **登录使用**
   - 教师后台：`http://服务器地址:8080/js`，管理员账号与密码见 `.env` 中的 `ADMIN_USERNAME`、`ADMIN_PASSWORD`
   - 学生入口：`http://服务器地址:8080/`

### 方式二：Windows 电脑试用（单机体验）

1. 安装 [Python 3.10+](https://www.python.org/downloads/) 和 [Node.js 20 LTS](https://nodejs.org/)。
2. 下载本仓库（Code → Download ZIP）并解压。
3. 双击 **`一键启动.bat`**，首次运行会自动安装依赖、建库、导入示例题库（约 3～5 分钟）。
4. 浏览器自动打开后，用 `backend\.env` 中的管理员账号登录。
5. 使用结束后双击 **`一键停止.bat`**。

### 方式三：机房无外网

使用 [机房局域网版](https://github.com/c200108/A_System_of_WFXXKJ_Simulating_Examination_LAN)：一台 Windows 7 及以上的教师机作为服务器，依赖全部离线安装，学生机在局域网内答题。

### 升级

```bash
cd A_System_of_WFXXKJ_Simulating_Examination
git pull && sudo ./deploy.sh
```

数据库与上传文件保存在 Docker 卷和 `data/` 目录中，升级不会丢失。系统管理员也可以在网页「系统设置 → 数据备份与系统更新」中一键升级。

## 🧭 使用流程

**教师**

1. **建班级与学生**：「学生」页面导入学生名单（Excel），系统按学号生成账号，初始密码 `123456`。
2. **建题库**：「题库」页面下载导入模板，填好后上传；也可上传 Word 试卷自动转换。
3. **组卷**：「组卷」页面设置大题、题型数量和分值，点击「生成试卷」，确认后存档。
4. **发布考试**：「考试」页面选择存档试卷和参加班级，设置时长与交卷规则后发布。
5. **看成绩**：考试过程中可实时查看交卷情况；结束后在「成绩分析」查看报告、导出 Excel，处理待批阅的操作题。

**学生**

1. 浏览器打开学生入口，或在机房电脑上双击学生端 exe。
2. 用学号（或姓名）和密码登录，建议首次登录后修改密码。
3. 在「考试」中进入老师发布的考试，答题完成后点击「交卷」。
4. 在「打字训练」中练习，成绩自动记录，教师可在「打字学情」中查看。

**机房学生端**

1. 在 [Releases](../../releases/latest) 下载学生端 exe（32 位版本兼容 32/64 位 Windows）。
2. 将 exe 复制到学生机，首次打开时在登录页右下角设置服务器地址；也可由教师在后台导出已写好地址的 exe 统一分发。
3. 学生登录后即可参加考试，操作题在真实的 Windows 和 WPS 中完成。

更详细的说明见 [部署指南](docs/部署指南.md)、[学生端说明](desktop/README.md)、[教师端 APP](android/README.md)、[项目结构](docs/项目结构.md)。

## ⚠️ 注意事项

- **保管好 `.env`**：其中保存数据库密码、`JWT_SECRET` 和管理员密码，不要提交到 Git 或发给他人；手工部署时务必替换其中所有 `change_this_` 开头的默认值。
- **学生初始密码**：新建与重置的学生账号初始密码均为 `123456`，请提醒学生首次登录后修改。
- **公网部署**：建议开启 HTTPS（见部署指南）；中国大陆服务器使用域名对外服务需完成 ICP 备案。
- **定期备份**：在「系统设置」中下载备份，或将 `backup/backup.sh` 加入定时任务；升级前先备份。
- **学生机浏览器**：网页端兼容 Chrome 69 及以上；Windows 7 机房建议使用学生端 exe。
- **个人信息保护**：系统会保存学生姓名、学号、班级与成绩，部署方应遵守《个人信息保护法》及学校数据管理规定，仅在授权范围内使用，不要将真实名单或成绩上传到公开仓库。
- **题库内容**：内置示例题目仅供演示与教学参考；正式考试或商业使用前，请自行确认题目来源的使用授权。
- **可选组件**：个人云盘基于 OpenList，在线编辑基于 ONLYOFFICE Docs，均以独立容器运行，遵循各自的开源许可。

## 🛠 技术栈

| 层 | 技术 |
|---|---|
| 后端 | Python 3.12、FastAPI、SQLAlchemy、Alembic |
| 数据库 | MySQL 8（服务器）/ SQLite（单机与局域网版） |
| 前端 | Vue 3、Vite、Element Plus、ECharts |
| 学生端 | C++ / Qt 5.15（静态链接，单文件） |
| 教师端 APP | Android 原生（Java） |
| 部署 | Docker Compose、Nginx |

## 📄 版权与许可

Copyright © 2026 **c200108**. All rights reserved.

- 本项目的源代码、界面设计、图标与文档由 **c200108** 主持创作，著作权归作者所有。
- 公开源代码仅供浏览与学习交流。未经作者书面授权，不得复制、修改、部署、分发或用于任何商业用途，完整条款见 [LICENSE](LICENSE)。
- 学校试用、商业授权与定制开发，请通过 [GitHub Issues](../../issues) 联系作者。
- 本项目使用的第三方组件（字体、前后端依赖库、OpenList、ONLYOFFICE、Qt 等）版权归各自所有者，并按其原有许可使用。
