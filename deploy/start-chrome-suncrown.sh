#!/bin/bash
# 在服务器图形桌面启动 Chrome，加载 Suncrown 辅助扩展并打开游戏
export DISPLAY=:1
export XDG_RUNTIME_DIR=/run/user/1001
export XAUTHORITY=/run/user/1001/gdm/Xauthority

CHROME=/usr/bin/google-chrome
EXT=/home/ubuntu/suncrown-assistant-extension
PROFILE=/home/ubuntu/.chrome-suncrown
URL="https://suncrown.tapegame.org/"

exec "$CHROME" \
  --user-data-dir="$PROFILE" \
  --load-extension="$EXT" \
  --disable-extensions-except="$EXT" \
  --no-first-run \
  --no-default-browser-check \
  --disable-session-crashed-bubble \
  --disable-features=Translate \
  --window-size=1440,900 \
  --window-position=0,0 \
  "$URL"
