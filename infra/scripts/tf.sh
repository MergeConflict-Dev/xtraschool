#!/usr/bin/env bash
# Run Terraform through Docker, so nothing has to be installed locally.
#
#   infra/scripts/tf.sh bootstrap apply
#   infra/scripts/tf.sh platform  plan
#   infra/scripts/tf.sh staging   apply
#   infra/scripts/tf.sh production plan
#
# The first argument is the layer, the rest are passed to Terraform. The
# backend config and -var-file for an environment are supplied automatically,
# because forgetting -var-file=staging.tfvars on a production apply is the
# kind of mistake that is only noticed afterwards.
#
# Credentials come from your own gcloud Application Default Credentials,
# mounted read-only. No service-account key is involved (ADR 0004). If an API
# call complains that no quota project is set, run:
#
#   gcloud auth application-default set-quota-project xtraschool-513706

set -euo pipefail

TF_VERSION="${TF_VERSION:-1.17}"

# Docker needs a host path it understands. Under Git Bash that means the
# Windows path (`pwd -W`) with forward slashes — backslashes are rejected, and
# the /z/... form Git Bash reports is meaningless to the daemon.
winpath() { (cd "$1" && { pwd -W 2>/dev/null || pwd; }) | tr '\\' '/'; }

REPO_ROOT="$(winpath "$(dirname "${BASH_SOURCE[0]}")/../..")"
TF_ROOT="${REPO_ROOT}/infra/terraform"

layer="${1:-}"
shift || true

if [[ -z "$layer" ]]; then
  echo "usage: $0 <bootstrap|platform|staging|production> <terraform args...>" >&2
  exit 2
fi

case "$layer" in
  bootstrap) dir="bootstrap"; backend=(); varfile=() ;;
  platform)  dir="platform";  backend=(-backend-config=backend.hcl); varfile=() ;;
  staging|production)
    dir="env"
    # Both environments share env/.terraform, which remembers the last
    # backend it was initialised against. -reconfigure re-points it without
    # touching state. Never -migrate-state here: that would copy staging's
    # state into production's prefix, and production would then believe it
    # owns staging's database.
    backend=(-reconfigure -backend-config="${layer}.backend.hcl")
    varfile=(-var-file="${layer}.tfvars")
    ;;
  *) echo "unknown layer: $layer" >&2; exit 2 ;;
esac

# ADC lives in a different place on Windows than the container expects.
if [[ -n "${APPDATA:-}" && -d "${APPDATA}/gcloud" ]]; then
  gcloud_dir="$(winpath "${APPDATA}/gcloud")"
else
  gcloud_dir="$(winpath "${HOME}/.config/gcloud")"
fi

run() {
  MSYS_NO_PATHCONV=1 docker run --rm -i \
    -v "${TF_ROOT}/${dir}:/wd" -w /wd \
    -v "${gcloud_dir}:/root/.config/gcloud:ro" \
    -e GOOGLE_APPLICATION_CREDENTIALS=/root/.config/gcloud/application_default_credentials.json \
    -e TF_IN_AUTOMATION=1 \
    "hashicorp/terraform:${TF_VERSION}" "$@"
}

# init is cheap and idempotent; running it every time removes a whole class of
# "works on my machine" problems after someone adds a provider.
run init -input=false -upgrade=false "${backend[@]}" >/dev/null

cmd="${1:-plan}"
shift || true

case "$cmd" in
  plan|apply|destroy) run "$cmd" -input=false "${varfile[@]}" "$@" ;;
  *) run "$cmd" "$@" ;;
esac
