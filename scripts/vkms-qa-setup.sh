#!/bin/bash
# vkms-qa-setup.sh — create a multi-head VKMS card for dominux QA.
# Run with sudo: sudo bash scripts/vkms-qa-setup.sh [CONNECTORS]
set -euo pipefail

NUM=${1:-3}
CFS=/sys/kernel/config/vkms
BASE=$CFS/dominux-qa

if [ ! -d /sys/kernel/config ]; then
    echo "configfs is not available" >&2
    exit 1
fi
mountpoint -q /sys/kernel/config || mount -t configfs none /sys/kernel/config
if [ ! -d "$CFS" ]; then
    modprobe vkms
    sleep 0.5
fi
if [ -d "$BASE" ]; then
    echo "$BASE already exists; run vkms-qa-teardown.sh first" >&2
    exit 1
fi

mkdir "$BASE"

for i in $(seq 0 $((NUM - 1))); do
    mkdir "$BASE/planes/primary$i" "$BASE/planes/cursor$i"
    printf '1' > "$BASE/planes/primary$i/type"
    printf '2' > "$BASE/planes/cursor$i/type"
    mkdir "$BASE/crtcs/crtc$i"
    mkdir "$BASE/encoders/encoder$i"
    mkdir "$BASE/connectors/connector$i"
    printf '1' > "$BASE/connectors/connector$i/status"
    ln -s "$BASE/crtcs/crtc$i" "$BASE/planes/primary$i/possible_crtcs/crtc$i"
    ln -s "$BASE/crtcs/crtc$i" "$BASE/planes/cursor$i/possible_crtcs/crtc$i"
    ln -s "$BASE/crtcs/crtc$i" "$BASE/encoders/encoder$i/possible_crtcs/crtc$i"
    ln -s "$BASE/encoders/encoder$i" "$BASE/connectors/connector$i/possible_encoders/encoder$i"
done

printf '1' > "$BASE/enabled"
sleep 1
echo "vkms-qa: created $NUM-output instance"
ls -1 /sys/class/drm
echo "connector status files (root-owned):"
ls -1 "$BASE"/connectors/*/status
