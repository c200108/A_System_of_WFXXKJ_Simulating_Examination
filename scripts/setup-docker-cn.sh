#!/usr/bin/env bash
# 国内服务器上准备 Docker 环境（Ubuntu 22.04 / Debian 系）。
#
#   sudo bash scripts/setup-docker-cn.sh
#
# 做三件事：
#   1. 用阿里云 apt 源装 Docker（官方 get.docker.com 在国内经常连不上）
#   2. 清掉 /etc/docker/daemon.json 里的 registry-mirrors（第三方镜像加速站），
#      让拉镜像先走 Docker Hub 官方（原文件先备份）
#   3. 验证能不能拉镜像：先官方 docker.io 两次，第 3 次阿里云镜像加速器
#
# 本项目拉镜像的规则（见 scripts/lib-images.sh）：先 docker.io 官方两次，
# 第 3 次改用阿里云镜像加速器（.env 里的 ALIYUN_MIRROR），不用其他第三方站。
# 验证阿里云那一步可以这样传地址：
#   ALIYUN_MIRROR=xxxxxxxx.mirror.aliyuncs.com sudo -E bash scripts/setup-docker-cn.sh

set -uo pipefail

C_CYAN='\033[36m'; C_GREEN='\033[32m'; C_YEL='\033[33m'; C_RED='\033[31m'; C_OFF='\033[0m'
step() { printf "\n${C_CYAN}%s${C_OFF}\n" "$1"; }
ok()   { printf "      ${C_GREEN}%s${C_OFF}\n" "$1"; }
warn() { printf "      ${C_YEL}%s${C_OFF}\n" "$1"; }
die()  { printf "\n${C_RED}[失败] %s${C_OFF}\n\n" "$1"; exit 1; }

[ "$(id -u)" = "0" ] || die "需要 root 权限，请用：sudo bash $0"

echo "=================================================="
echo "   Docker 国内环境准备（Ubuntu / Debian）"
echo "=================================================="

# ---------------------------------------------------------------- 1 装 Docker
step "[1/4] 检查 Docker..."

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    ok "已安装  $(docker --version | sed 's/Docker version //')"
else
    warn "未安装（或缺 compose 插件），用阿里云源安装"

    . /etc/os-release
    CODENAME="${VERSION_CODENAME:-jammy}"
    DISTRO_ID="${ID:-ubuntu}"

    apt-get update -qq || die "apt update 失败，先确认系统的 apt 源可用"
    apt-get install -y -qq ca-certificates curl gnupg >/dev/null || die "基础包安装失败"

    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://mirrors.aliyun.com/docker-ce/linux/${DISTRO_ID}/gpg" \
        | gpg --dearmor -o /etc/apt/keyrings/docker.gpg --yes \
        || die "下载 Docker GPG 密钥失败，检查服务器能否访问 mirrors.aliyun.com"
    chmod a+r /etc/apt/keyrings/docker.gpg

    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://mirrors.aliyun.com/docker-ce/linux/${DISTRO_ID} ${CODENAME} stable" \
        > /etc/apt/sources.list.d/docker.list

    apt-get update -qq || die "添加 Docker 源后 apt update 失败"
    apt-get install -y -qq docker-ce docker-ce-cli containerd.io \
        docker-buildx-plugin docker-compose-plugin >/dev/null \
        || die "Docker 安装失败"

    systemctl enable --now docker >/dev/null 2>&1
    ok "已安装  $(docker --version | sed 's/Docker version //')"
fi

# ---------------------------------------------------------------- 2 清掉第三方加速站
step "[2/3] 检查 /etc/docker/daemon.json..."

DJ=/etc/docker/daemon.json
if [ -f "$DJ" ] && grep -q '"registry-mirrors"' "$DJ"; then
    cp "$DJ" "$DJ.bak.$(date +%s)"
    warn "原配置已备份为 $DJ.bak.*"
    if command -v python3 >/dev/null 2>&1 && python3 - "$DJ" <<'PYEOF'
import json, sys
p = sys.argv[1]
d = json.load(open(p))
d.pop("registry-mirrors", None)
json.dump(d, open(p, "w"), indent=2)
PYEOF
    then
        ok "已去掉 registry-mirrors（第三方镜像加速站）"
        systemctl daemon-reload
        systemctl restart docker || die "Docker 重启失败，检查 $DJ 语法（备份在 $DJ.bak.*）"
        sleep 3
        ok "Docker 已重启"
    else
        die "没能自动改 $DJ（缺 python3 或文件不是合法 JSON）。
      手动打开它，删掉 \"registry-mirrors\" 那一项，再 sudo systemctl restart docker"
    fi
else
    ok "没有配置第三方镜像加速站，拉镜像直接走 Docker Hub 官方"
fi

# ---------------------------------------------------------------- 3 验证
step "[3/3] 拉取测试镜像验证..."
PULLED=0
for i in 1 2; do
    echo "      第 $i 次：Docker Hub 官方（docker.io）"
    if timeout 120 docker pull docker.io/library/hello-world >/dev/null 2>&1; then
        PULLED=1; ok "官方源可用"; break
    fi
done
if [ "$PULLED" = 0 ]; then
    M="${ALIYUN_MIRROR:-}"; M="${M#https://}"; M="${M#http://}"; M="${M%/}"
    if [ -n "$M" ]; then
        echo "      第 3 次：阿里云镜像加速器 $M"
        if timeout 120 docker pull "$M/library/hello-world" >/dev/null 2>&1; then
            PULLED=1; ok "官方源拉不动，阿里云镜像加速器可用（部署时第 3 次会用它）"
            docker rmi "$M/library/hello-world" >/dev/null 2>&1 || true
        fi
    fi
fi
docker rmi docker.io/library/hello-world >/dev/null 2>&1 || true
[ "$PULLED" = 1 ] || warn "官方源两次都没拉成${M:+，阿里云镜像加速器也不通}。
      部署前在项目 .env 里填上阿里云镜像加速器地址（第 3 次会用它）：
        ALIYUN_MIRROR=xxxxxxxx.mirror.aliyuncs.com
      在 https://cr.console.aliyun.com「镜像工具 → 镜像加速器」里复制。"

echo
echo "=================================================="
echo "  Docker 环境就绪"
echo
echo "  接下来在项目目录里执行："
echo "    ./deploy.sh"
echo "=================================================="
