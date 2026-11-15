FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer python3 python3-uno python3-lxml \
    fonts-liberation fonts-dejavu-core fontconfig ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 finalizer
WORKDIR /app
COPY document.py worker.py server.py ./
USER finalizer
ENV HOME=/tmp/office-home PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
EXPOSE 8080
CMD ["python3", "server.py"]
