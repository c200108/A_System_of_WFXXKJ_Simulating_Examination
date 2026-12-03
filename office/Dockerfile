# 个人云盘在线编辑用的 OnlyOffice 文档服务器（2.33.0），在官方镜像上多装一套中英文字体。
#
# 为什么要装：OnlyOffice 自带的中文字体很少，Word 里的宋体、黑体、楷体、仿宋会被随便换成一种，
# 排版就乱了。这里装的都是**能自由分发**的开源字体，覆盖常见字形：
#
#   宋体 / 明体类   Noto Serif CJK（思源宋体）、AR PL UMing（文鼎明体）
#   黑体类          Noto Sans CJK（思源黑体）、文泉驿正黑、文泉驿微米黑
#   楷体            AR PL UKai（文鼎楷体）
#   英文            Liberation（和 Arial / Times New Roman / Courier New 字宽一致）、
#                   Carlito / Caladea（和 Calibri / Cambria 字宽一致）、DejaVu、URW（Helvetica 等）
#
# 字宽一致 = 换了字体但每行断在同一个字上、页数不变，版式基本和 Office 里一样。
# 要做到和 Windows 上一模一样，还得用微软原装的字体（宋体 simsun.ttc、黑体 simhei.ttf、微软雅黑 msyh.ttc、
# 楷体、仿宋、Arial、Times New Roman、Calibri……）。它们有版权，不能放进仓库：学校有正版 Windows 的，
# 从任一台电脑的 C:\Windows\Fonts 拷到服务器项目目录的 data/office-fonts/，再
# sudo docker compose restart onlyoffice 就会用上（docker-compose.yml 把那个目录挂进来了）。
# 官方镜像每次启动都会重新扫一遍字体（GENERATE_FONTS 默认开着），装进来、拷进去的都认。

ARG REGISTRY=docker.io
FROM ${REGISTRY}/onlyoffice/documentserver:9.4.0

# 国内服务器直连 Ubuntu 源很慢，换阿里云（官方镜像是 Ubuntu 24.04，源写在 ubuntu.sources 里）
RUN sed -i 's#http://archive.ubuntu.com#http://mirrors.aliyun.com#g; s#http://security.ubuntu.com#http://mirrors.aliyun.com#g' \
        /etc/apt/sources.list.d/ubuntu.sources 2>/dev/null || true; \
    apt-get update \
 && apt-get install -y --no-install-recommends \
        fonts-noto-cjk fonts-noto-cjk-extra \
        fonts-wqy-zenhei fonts-wqy-microhei \
        fonts-arphic-ukai fonts-arphic-uming \
        fonts-liberation fonts-liberation2 \
        fonts-crosextra-carlito fonts-crosextra-caladea \
        fonts-dejavu-core fonts-urw-base35 \
 && for extra in fonts-lxgw-wenkai fonts-noto-core fonts-noto-mono; do \
        apt-get install -y --no-install-recommends "$extra" || echo "（可选字体 $extra 装不上，跳过）"; \
    done \
 && rm -rf /var/lib/apt/lists/*
