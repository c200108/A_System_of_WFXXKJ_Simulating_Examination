# 基础镜像仓库默认 Docker Hub 官方；拉不动时 scripts/lib-images.sh 第 3 次会把
# REGISTRY 换成公共镜像站（DaoCloud / 1ms）地址，不必改这个文件。
ARG REGISTRY=docker.io
FROM ${REGISTRY}/library/python:3.12-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 TZ=Asia/Shanghai

WORKDIR /app

RUN sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true

COPY requirements.txt .
RUN pip install --no-cache-dir -i https://mirrors.aliyun.com/pypi/simple --trusted-host mirrors.aliyun.com -r requirements.txt

COPY . .
RUN chmod +x entrypoint.sh && mkdir -p data/uploads/images data/uploads/imports

EXPOSE 8000
CMD ["./entrypoint.sh"]
