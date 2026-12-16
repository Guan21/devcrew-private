#!/usr/bin/env bash
set -euo pipefail
test "$(id -u)" != 0
args=()
if [[ "$QA_REQUIRE_KVM" == true ]]; then
  [[ "$VM_MODE" == desktop ]]
  args=(--require-kvm)
fi
if (( $# )); then
  [[ $# == 1 && "$1" == --check-kvm && "$QA_REQUIRE_KVM" == true ]]
  args=(--check-kvm)
fi

# Use the runner's existing virtualization group only for the lifetime of the QA process.
if [[ "$VM_MODE" = desktop && -c /dev/kvm && "$(stat -c %G /dev/kvm)" = kvm ]] &&
   sudo -n -u "$(id -un)" -g kvm test -w /dev/kvm; then
  exec sudo -n -u "$(id -un)" -g kvm env -i PATH=/usr/bin:/bin \
    GITHUB_ACTIONS=true GITHUB_REPOSITORY="$GITHUB_REPOSITORY" RUNNER_ENVIRONMENT="$RUNNER_ENVIRONMENT" \
    RUNNER_OS="$RUNNER_OS" PRODUCT_SHA="$PRODUCT_SHA" PRODUCT_TREE="$PRODUCT_TREE" \
    RUNNER_TEMP="$RUNNER_TEMP" GITHUB_SHA="$GITHUB_SHA" GITHUB_RUN_ID="$GITHUB_RUN_ID" VM_MODE="$VM_MODE" \
    QA_TCG_SINGLE="$QA_TCG_SINGLE" /usr/bin/python3 v/acceptance-runner/lan-vm.py "${args[@]}"
else
  exec python3 v/acceptance-runner/lan-vm.py "${args[@]}"
fi
