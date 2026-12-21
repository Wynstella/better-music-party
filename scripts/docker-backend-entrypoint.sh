#!/bin/sh
set -eu

validate_admin_input() {
    case "$2" in
        *[![:space:]]*) ;;
        *) printf '%s must contain a credential.\n' "$1" >&2; exit 1 ;;
    esac
    if [ "$(printf '%s' "$2" | tr -d '[:cntrl:]')" != "$2" ]; then
        printf '%s must be a single line without control characters.\n' "$1" >&2
        exit 1
    fi
}

if [ "${MusicApi__NeteaseCloudMusic__Enabled:-false}" = true ]; then
    validate_admin_input MUSICPARTY_NETEASE_COOKIE "${MusicApi__NeteaseCloudMusic__Cookie:-}"
fi
if [ "${MusicApi__QQMusic__Enabled:-false}" = true ]; then
    validate_admin_input MUSICPARTY_QQ_COOKIE "${MusicApi__QQMusic__Cookie:-}"
fi
if [ "${MusicApi__Bilibili__Enabled:-false}" = true ]; then
    validate_admin_input MUSICPARTY_BILIBILI_SESSDATA "${MusicApi__Bilibili__SESSDATA:-}"
fi

exec "$@"
