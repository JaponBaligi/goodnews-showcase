FROM n8nio/n8n:2.33.7

USER root

ADD https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-amd64-static.tar.xz /tmp/ffmpeg.tar.xz

RUN mkdir -p /tmp/ffmpeg \
 && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp/ffmpeg --strip-components=1 \
 && mv /tmp/ffmpeg/ffmpeg /usr/local/bin/ffmpeg \
 && mv /tmp/ffmpeg/ffprobe /usr/local/bin/ffprobe \
 && chmod +x /usr/local/bin/ffmpeg /usr/local/bin/ffprobe \
 && rm -rf /tmp/ffmpeg /tmp/ffmpeg.tar.xz

USER node
