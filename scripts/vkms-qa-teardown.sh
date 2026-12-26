#!/bin/bash
# vkms-qa-teardown.sh — remove the dominux-qa VKMS instance.
# Run with sudo: sudo bash scripts/vkms-qa-teardown.sh
set -euo pipefail

BASE=/sys/kernel/config/vkms/dominux-qa
[ -d "$BASE" ] || exit 0

printf '0' > "$BASE/enabled" || true
sleep 0.2
find "$BASE" -type l -delete
rmdir "$BASE"/planes/* "$BASE"/crtcs/* "$BASE"/encoders/* "$BASE"/connectors/* 2>/dev/null || true
rmdir "$BASE" 2>/dev/null || true
echo "vkms-qa: removed"
